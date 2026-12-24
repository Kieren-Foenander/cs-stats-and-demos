//! Local website: match history, duels and the data behind the 3D viewer.
//!
//! Listens on loopback only. Requests must name a loopback host, so another
//! website cannot reach it by rebinding its own DNS name. By itself it only
//! writes the 3D models, exported the first time a map is opened, and the
//! insights it draws from each Demo. Textures are read from the local CS2
//! install as they are asked for. Signing in to Steam and fetching matches
//! are POST requests, taken from its own pages only.

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};

use crate::duels::{self, Timeline};
use crate::game_files::{self, Archive};
use crate::geometry::{self, Mesh};
use crate::insights::library::Library;
use crate::insights::odds::Odds;
use crate::insights::{MatchInsights, view};
use crate::match_facts::{MatchFacts, PlayerId};
use crate::storage::Store;
use crate::{autofetch, config, metrics, parser_adapter, steam};

/// Parsed Demos kept in memory. One is roughly 100 MB.
const CACHED_MATCHES: usize = 3;
const MAX_HEADER_BYTES: u64 = 32 * 1024;
/// Exported models live in a folder of this name, so a new format starts afresh.
const SCENE_FORMAT: &str = "v2";

pub struct Options {
    pub port: u16,
    pub web_root: PathBuf,
}

struct Site {
    web_root: PathBuf,
    asset_root: PathBuf,
    matches: Mutex<VecDeque<(String, Arc<LoadedMatch>)>>,
    exports: Mutex<HashMap<String, Export>>,
    /// Exports share the player and gun models, so they run one at a time.
    exporting: Mutex<()>,
    archives: Mutex<HashMap<PathBuf, (SystemTime, Arc<Archive>)>>,
    insights: Arc<Library>,
    steam: Arc<steam::Desk>,
}

enum Export {
    Running,
    Failed(String),
}

struct LoadedMatch {
    facts: MatchFacts,
    player: PlayerId,
    mesh: Option<Mesh>,
}

struct Reply {
    status: &'static str,
    kind: &'static str,
    body: Body,
}

enum Body {
    Bytes(Vec<u8>),
    File(File, u64),
}

pub fn asset_root() -> PathBuf {
    std::env::var_os("OMARCS_ASSETS")
        .map_or_else(|| config::data_home().join("omarcs/web"), PathBuf::from)
        .join(SCENE_FORMAT)
}

/// Every request has its own thread, and by default the system allocator lets
/// each of them hold on to the large textures it has handled.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn share_memory() {
    const M_ARENA_MAX: std::ffi::c_int = -8;
    unsafe extern "C" {
        fn mallopt(param: std::ffi::c_int, value: std::ffi::c_int) -> std::ffi::c_int;
    }
    // SAFETY: a plain setting of the C library, made before any thread starts.
    unsafe { mallopt(M_ARENA_MAX, 2) };
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn share_memory() {}

pub fn run(options: Options) -> Result<u8> {
    share_memory();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, options.port))
        .with_context(|| format!("port {} is already in use", options.port))?;
    if !options.web_root.join("index.html").is_file() {
        eprintln!(
            "No website found in {}. Build it with `bun run build` in web/.",
            options.web_root.display()
        );
    }
    if let Err(problem) = autofetch::install_vrf() {
        eprintln!("Warning: map exporter is unavailable: {problem:#}");
    }
    println!("omarCS is at http://localhost:{}", options.port);
    let site = Arc::new(Site {
        web_root: options.web_root,
        asset_root: asset_root(),
        matches: Mutex::default(),
        exports: Mutex::default(),
        exporting: Mutex::default(),
        archives: Mutex::default(),
        insights: Library::open(),
        steam: Arc::default(),
    });
    for stream in listener.incoming().flatten() {
        let site = Arc::clone(&site);
        thread::spawn(move || {
            let _ = site.handle(stream);
        });
    }
    Ok(0)
}

impl Site {
    fn handle(self: &Arc<Self>, mut stream: TcpStream) -> Result<()> {
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut reader = BufReader::new(stream.try_clone()?).take(MAX_HEADER_BYTES);
        let mut request = String::new();
        reader.read_line(&mut request)?;
        let mut host = String::new();
        let mut origin = String::new();
        let mut same_origin = false;
        let mut cross_site = false;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line)? == 0 || line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("host") {
                    host = value.trim().to_owned();
                } else if name.eq_ignore_ascii_case("origin") {
                    origin = value.trim().to_owned();
                } else if name.eq_ignore_ascii_case("sec-fetch-site") {
                    same_origin = value.trim() == "same-origin";
                    cross_site = value.trim().eq_ignore_ascii_case("cross-site");
                }
            }
        }
        let mut parts = request.split_whitespace();
        let reply = match (parts.next(), parts.next()) {
            _ if !loopback_host(&host) => error("403 Forbidden", "unexpected host"),
            (_, Some(target)) if cross_site && target.starts_with("/api/") => {
                error("403 Forbidden", "requests from other sites are refused")
            }
            (Some("GET"), Some(target)) => self.route(target),
            (Some("POST"), Some(target)) if target.starts_with("/api/") => {
                if own_page(&host, &origin, same_origin) {
                    self.act(target)
                } else {
                    error("403 Forbidden", "only this website may ask for that")
                }
            }
            _ => error("405 Method Not Allowed", "this address can only be read"),
        };
        let length = match &reply.body {
            Body::Bytes(bytes) => bytes.len() as u64,
            Body::File(_, length) => *length,
        };
        // The game's pictures and the typeface change about as often as CS2
        // updates, and a page full of them should not ask again each visit.
        let keep = if reply.status == "200 OK"
            && (reply.kind.starts_with("image/") || reply.kind == "font/woff2")
        {
            "max-age=86400"
        } else {
            "no-cache"
        };
        write!(
            stream,
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {length}\r\nCache-Control: {keep}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
            reply.status, reply.kind
        )?;
        match reply.body {
            Body::Bytes(bytes) => stream.write_all(&bytes)?,
            Body::File(mut file, _) => {
                std::io::copy(&mut file, &mut stream)?;
            }
        }
        Ok(())
    }

    fn route(self: &Arc<Self>, target: &str) -> Reply {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let segments = path.trim_matches('/').split('/').collect::<Vec<_>>();
        let result = match segments.as_slice() {
            ["api", "matches"] => self.matches().map(json_reply),
            ["api", "matches", id] => self.match_page(id).map(json_reply),
            ["api", "matches", id, "duels"] => self.duels(id).map(json_reply),
            ["api", "matches", id, "ticks"] => self.ticks(id, query),
            ["api", "matches", id, "replay"] => self.load(id).map(|loaded| {
                json_reply(loaded.facts.replay.overview(&loaded.facts, loaded.player))
            }),
            ["api", "matches", id, "replay", round] => self.replay_round(id, round),
            ["api", "insights"] => Ok(json_reply(self.insights())),
            ["api", "insights", "progress"] => Ok(json_reply(json!(self.insights.progress()))),
            ["api", "insights", id] => self.match_insights(id).map(json_reply),
            ["api", "steam"] => Ok(json_reply(self.steam.status())),
            ["api", "settings"] => Ok(json_reply(game_look())),
            ["api", "scene", map] => self.scene(map).map(json_reply),
            ["api", "texture", map, largest, name @ ..] => {
                self.texture(map, largest, &name.join("/"))
            }
            ["api", "radar", map] => self.radar(map).map(json_reply),
            ["api", "icon", folder, name] => self.icon(folder, name),
            ["api", "art", map, height, view] => self.art(map, height, view),
            ["assets", rest @ ..] => return static_file(&self.asset_root, &rest.join("/")),
            [""] => return static_file(&self.web_root, "index.html"),
            rest => return static_file(&self.web_root, &rest.join("/")),
        };
        result.unwrap_or_else(|problem| error("404 Not Found", &format!("{problem:#}")))
    }

    /// Requests that change something. They carry no body and only reach this
    /// point from a page of this very website.
    fn act(&self, target: &str) -> Reply {
        match target.strip_prefix("/api/steam/") {
            Some(action) => self
                .steam
                .act(action)
                .map(json_reply)
                .unwrap_or_else(|problem| error("400 Bad Request", &format!("{problem:#}"))),
            None => error("404 Not Found", "there is no such action"),
        }
    }

    fn matches(&self) -> Result<Value> {
        let store = Store::open(None)?;
        let insights = self.insights.all();
        let matches = store
            .matches(1000)?
            .into_iter()
            .map(|mut report| {
                let known = report["id"].as_str().and_then(|id| insights.get(id));
                let highlights = highlights(&report, known.map(Arc::as_ref));
                // The list only needs the headline numbers.
                if let Some(report) = report.as_object_mut() {
                    for heavy in ["sprays", "path"] {
                        report.remove(heavy);
                    }
                    report.insert("highlights".into(), highlights);
                    if let Some(known) = known {
                        report.insert("rank".into(), json!(known.rank));
                    }
                }
                report
            })
            .collect::<Vec<_>>();
        Ok(json!({ "matches": matches }))
    }

    /// A Match Report with the guns of its highlights filled in.
    fn match_page(&self, id: &str) -> Result<Value> {
        let mut report = self.report(id)?;
        let insights = self.insights.all();
        report["highlights"] = highlights(&report, insights.get(id).map(Arc::as_ref));
        Ok(report)
    }

    fn report(&self, id: &str) -> Result<Value> {
        Store::open(None)?
            .matches(1000)?
            .into_iter()
            .find(|report| report["id"] == id)
            .ok_or_else(|| anyhow!("no match {id}"))
    }

    fn load(&self, id: &str) -> Result<Arc<LoadedMatch>> {
        // Held while parsing, so two requests for one match parse it once.
        let mut cache = self.matches.lock().unwrap_or_else(|lock| lock.into_inner());
        if let Some(index) = cache.iter().position(|(cached, _)| cached == id) {
            let entry = cache.remove(index).expect("cached match");
            let found = Arc::clone(&entry.1);
            cache.push_front(entry);
            return Ok(found);
        }
        let report = self.report(id)?;
        let path = report["path"].as_str().unwrap_or_default();
        let demo = Path::new(path);
        if !demo.is_file() {
            return Err(anyhow!("the Demo for this match is no longer on disk"));
        }
        let parsed = parser_adapter::parse(demo)?;
        let facts = MatchFacts::from_output(parsed.output);
        let selector = report["player"]["steamId"].as_str().unwrap_or_default();
        let player = metrics::resolve_player(&facts, selector)?;
        let mesh = geometry::load_map_mesh(&facts.map);
        let loaded = Arc::new(LoadedMatch {
            facts,
            player,
            mesh,
        });
        cache.push_front((id.to_owned(), Arc::clone(&loaded)));
        cache.truncate(CACHED_MATCHES);
        Ok(loaded)
    }

    fn duels(&self, id: &str) -> Result<Value> {
        let loaded = self.load(id)?;
        let facts = &loaded.facts;
        let timeline = Timeline::new(&facts.ticks);
        let duels = duels::calculate(facts, &timeline, loaded.player, loaded.mesh.as_ref());
        Ok(json!({
            "map": facts.map,
            "player": loaded.player.0.to_string(),
            "geometry": loaded.mesh.is_some(),
            "players": facts.players.iter().map(|player| json!({
                "steamId": player.steam_id.0.to_string(),
                "name": player.name,
            })).collect::<Vec<_>>(),
            "weapons": facts.ticks.weapon_names(),
            "rounds": facts.rounds,
            "duels": duels,
        }))
    }

    /// What every match says about the player, as far as it is known yet.
    fn insights(&self) -> Value {
        let matches = self.insights.all();
        let odds = Odds::learn(matches.values().map(Arc::as_ref));
        let mut all = view::all(&matches, &odds);
        all["progress"] = json!(self.insights.progress());
        all["order"] = json!(self.insights.order());
        all
    }

    fn match_insights(&self, id: &str) -> Result<Value> {
        let matches = self.insights.all();
        if let Some(insights) = matches.get(id) {
            let odds = Odds::learn(matches.values().map(Arc::as_ref));
            return Ok(view::one(insights, &odds));
        }
        let progress = self.insights.progress();
        Ok(json!({ "missing": progress.missing.get(id), "progress": progress }))
    }

    fn replay_round(&self, id: &str, round: &str) -> Result<Reply> {
        let loaded = self.load(id)?;
        let round = round
            .parse::<usize>()
            .ok()
            .and_then(|number| loaded.facts.rounds.get(number.checked_sub(1)?))
            .with_context(|| format!("no round {round}"))?;
        Ok(json_reply(loaded.facts.replay.round(
            &loaded.facts,
            round,
            loaded.mesh.as_ref(),
        )))
    }

    /// Player state for a tick range: per tick, per player in `players` order,
    /// x y z pitch yaw duck (f32), health and side (u8), index in `weapons` (u16).
    fn ticks(&self, id: &str, query: &str) -> Result<Reply> {
        const MAX_RANGE: i32 = 64 * 240;
        let number = |name: &str| {
            query
                .split('&')
                .filter_map(|pair| pair.split_once('='))
                .find(|(key, _)| *key == name)
                .and_then(|(_, value)| value.parse::<i32>().ok())
                .ok_or_else(|| anyhow!("missing {name}"))
        };
        let (from, to) = (number("from")?, number("to")?);
        if to < from || to.saturating_sub(from) > MAX_RANGE {
            return Err(anyhow!("tick range is empty or too long"));
        }
        let loaded = self.load(id)?;
        let facts = &loaded.facts;
        let timeline = Timeline::new(&facts.ticks);
        let mut bytes = Vec::with_capacity((to - from + 1) as usize * facts.players.len() * 28);
        for tick in from..=to {
            for player in &facts.players {
                let Some(row) = timeline.row(player.steam_id, tick) else {
                    bytes.extend([0; 28]);
                    continue;
                };
                let ticks = &facts.ticks;
                let origin = ticks.origin(row);
                for value in [
                    origin[0],
                    origin[1],
                    origin[2],
                    ticks.pitch(row),
                    ticks.yaw(row),
                    ticks.duck_amount(row),
                ] {
                    bytes.extend(value.to_le_bytes());
                }
                bytes.extend([
                    ticks.health(row).clamp(0, 255) as u8,
                    duels::side_number(ticks.side(row)),
                ]);
                bytes.extend((ticks.weapon_index(row) as u16).to_le_bytes());
            }
        }
        Ok(Reply {
            status: "200 OK",
            kind: "application/octet-stream",
            body: Body::Bytes(bytes),
        })
    }

    /// A texture as the game stores it, no wider or taller than `largest`.
    fn texture(&self, map: &str, largest: &str, name: &str) -> Result<Reply> {
        let map = map_path(map).with_context(|| format!("{map} is not a map name"))?;
        let largest = largest.parse().context("texture size is not a number")?;
        let name = name
            .strip_suffix(".vtex")
            .context("only textures can be read")?;
        let maps = geometry::cs2_maps_root().context("could not find a local CS2 install")?;
        let game = maps
            .parent()
            .context("could not find a local CS2 install")?;
        for path in [
            maps.join(format!("{map}.vpk")),
            game.join("pak01_dir.vpk"),
            game.with_file_name("core").join("pak01_dir.vpk"),
        ] {
            if let Some(file) = self.archive(&path)?.read(&format!("{name}.vtex_c"))? {
                return Ok(Reply {
                    status: "200 OK",
                    kind: "application/octet-stream",
                    body: Body::Bytes(game_files::texture(&file, largest)?),
                });
            }
        }
        Err(anyhow!("CS2 has no texture {name}"))
    }

    fn game_file(&self, name: &str) -> Result<Option<Vec<u8>>> {
        let maps = geometry::cs2_maps_root().context("could not find a local CS2 install")?;
        self.archive(&maps.with_file_name("pak01_dir.vpk"))?
            .read(name)
    }

    /// Where a map's radar pictures belong in the world, highest floor first.
    fn radar(&self, map: &str) -> Result<Value> {
        if !map_name(map) {
            return Err(anyhow!("{map} is not a map name"));
        }
        let text = self
            .game_file(&format!("resource/overviews/{map}.txt"))?
            .with_context(|| format!("CS2 has no radar for {map}"))?;
        game_files::overview(map, &String::from_utf8_lossy(&text))
    }

    /// One of the game's own pictures of a weapon or a kill.
    fn icon(&self, folder: &str, name: &str) -> Result<Reply> {
        let folder = match folder {
            "equipment" => "icons/equipment",
            "ui" => "icons/ui",
            "kill" => "hud/deathnotice",
            "map" => "map_icons",
            "rank" => "icons/skillgroups",
            _ => bail!("no icons in {folder}"),
        };
        let file = name
            .strip_suffix(".svg")
            .map(|name| self.game_file(&format!("panorama/images/{folder}/{name}.vsvg_c")))
            .transpose()?
            .flatten()
            .with_context(|| format!("CS2 has no icon {name}"))?;
        Ok(Reply {
            status: "200 OK",
            kind: "image/svg+xml",
            body: Body::Bytes(game_files::drawing(&file)?.to_vec()),
        })
    }

    /// A map's loading screen, 360, 720 or 1080 pixels high. View 0 is the
    /// one from the main menu; the others only come in the larger sizes. A few
    /// are missing or packed in a way browsers cannot read: those are shown
    /// smaller, or else as the first one.
    fn art(&self, map: &str, height: &str, view: &str) -> Result<Reply> {
        if !map_name(map) {
            bail!("{map} is not a map name");
        }
        if !["360p", "720p", "1080p"].contains(&height) {
            bail!("no pictures of size {height}");
        }
        let view = view.parse::<u8>().context("view is not a number")?;
        let named = |height: &str, name: &str| {
            format!("panorama/images/map_icons/screenshots/{height}/{name}_png.vtex_c")
        };
        let other = format!("{map}_{view}");
        let mut choices = vec![named(height, map)];
        if view > 0 {
            choices.splice(0..0, [named(height, &other), named("720p", &other)]);
        }
        for choice in choices {
            let Some(file) = self.game_file(&choice)? else {
                continue;
            };
            if let Ok(photo) = game_files::photo(&file) {
                return Ok(Reply {
                    status: "200 OK",
                    kind: "image/png",
                    body: Body::Bytes(photo.to_vec()),
                });
            }
        }
        bail!("CS2 has no picture of {map}")
    }

    /// Opened again when a game update replaces it.
    fn archive(&self, path: &Path) -> Result<Arc<Archive>> {
        let changed = path.metadata()?.modified()?;
        let mut archives = self
            .archives
            .lock()
            .unwrap_or_else(|lock| lock.into_inner());
        if let Some((seen, archive)) = archives.get(path)
            && *seen == changed
        {
            return Ok(Arc::clone(archive));
        }
        let archive = Arc::new(Archive::open(path)?);
        archives.insert(path.to_owned(), (changed, Arc::clone(&archive)));
        Ok(archive)
    }

    /// Whether a map can be shown, starting its export if it cannot yet.
    fn scene(self: &Arc<Self>, map: &str) -> Result<Value> {
        if !map_name(map) {
            return Err(anyhow!("{map} is not a map name"));
        }
        let mut exports = self.exports.lock().unwrap_or_else(|lock| lock.into_inner());
        match exports.get(map) {
            Some(Export::Running) => return Ok(json!({ "status": "preparing" })),
            // Reported once, so reloading the page tries again.
            Some(Export::Failed(message)) => {
                let reply = json!({ "status": "failed", "message": message });
                exports.remove(map);
                return Ok(reply);
            }
            None => {}
        }
        if self.exported(map) {
            return Ok(json!({ "status": "ready" }));
        }
        exports.insert(map.to_owned(), Export::Running);
        let (site, map) = (Arc::clone(self), map.to_owned());
        thread::spawn(move || {
            println!("Exporting {map} from CS2…");
            let result = site.export(&map);
            let mut exports = site.exports.lock().unwrap_or_else(|lock| lock.into_inner());
            match result {
                Ok(()) => {
                    println!("{map} is ready");
                    exports.remove(&map);
                }
                Err(problem) => {
                    eprintln!("Could not export {map}: {problem:#}");
                    exports.insert(map, Export::Failed(format!("{problem:#}")));
                }
            }
        });
        Ok(json!({ "status": "preparing" }))
    }

    /// Textures are read from the game as they are now, so an export from
    /// before a game update has to be made again.
    fn exported(&self, map: &str) -> bool {
        let changed = |path: PathBuf| path.metadata().and_then(|file| file.modified()).ok();
        let maps = geometry::cs2_maps_root();
        let world = (format!("{map}.json"), format!("{map}.vpk"));
        [
            ("looks.json".to_owned(), "../pak01_dir.vpk".to_owned()),
            ("player-t.glb".to_owned(), "../pak01_dir.vpk".to_owned()),
            ("player-ct.glb".to_owned(), "../pak01_dir.vpk".to_owned()),
            ("effects.json".to_owned(), "../pak01_dir.vpk".to_owned()),
            ("defuse.glb".to_owned(), "../pak01_dir.vpk".to_owned()),
            world,
        ]
        .into_iter()
        .all(|(name, source)| {
            let source = maps.as_ref().and_then(|maps| changed(maps.join(source)));
            changed(self.asset_root.join(name))
                .is_some_and(|made| source.is_none_or(|new| made > new))
        })
    }

    fn export(&self, map: &str) -> Result<()> {
        let _turn = self
            .exporting
            .lock()
            .unwrap_or_else(|lock| lock.into_inner());
        let project = self
            .web_root
            .parent()
            .filter(|folder| folder.join("node_modules").is_dir())
            .context("the web folder is not set up. Run `bun install` in web/, then reload")?;
        let output = Command::new("bun")
            .args(["tools/assets.mjs", map])
            .current_dir(project)
            .env(
                "OMARCS_VRF",
                autofetch::vrf_root().join("Source2Viewer-CLI"),
            )
            .env("OMARCS_ASSETS", &self.asset_root)
            .stdin(Stdio::null())
            .output()
            .context("could not run Bun, which exports the models")?;
        if self.asset_root.join(format!("{map}.json")).is_file() && output.status.success() {
            return Ok(());
        }
        let said = [output.stderr, output.stdout].concat();
        let said = String::from_utf8_lossy(&said);
        let reason = said.lines().map(str::trim).find(|line| !line.is_empty());
        Err(anyhow!(
            "{}",
            reason.unwrap_or("the export stopped without saying why")
        ))
    }
}

/// The best moments of a match as a list shows them: when, how many kills and
/// with what. Guns are only known for a Demo that has been analysed.
fn highlights(report: &Value, insights: Option<&MatchInsights>) -> Value {
    let light = |found: &Value| {
        let ticks = found["killTicks"].as_array().cloned().unwrap_or_default();
        let kills = insights.map(|insights| {
            ticks
                .iter()
                .map(|tick| {
                    insights
                        .kills
                        .iter()
                        .find(|kill| {
                            json!(kill.tick) == *tick
                                && kill
                                    .killer
                                    .as_ref()
                                    .is_some_and(|killer| killer.seat == insights.owner)
                        })
                        .map(|kill| json!({ "weapon": kill.weapon, "headshot": kill.headshot }))
                })
                .collect::<Vec<_>>()
        });
        let round = insights.and_then(|insights| {
            let number = found["round"].as_u64()? as usize;
            insights.rounds.iter().find(|round| round.number == number)
        });
        json!({
            "id": found["id"],
            "round": found["round"],
            "labels": found["labels"],
            "kills": found["kills"],
            "score": found["score"],
            "startTick": found["startTick"],
            "endTick": found["endTick"],
            "killTicks": ticks,
            "with": kills,
            "side": round.map(|round| round.side),
            "won": round.map(|round| round.winner == round.side),
        })
    };
    report["highlights"]
        .as_array()
        .into_iter()
        .flatten()
        .map(light)
        .collect()
}

/// The player's own viewmodel and crosshair, so replays look like their game.
fn game_look() -> Value {
    config::game_settings(&["viewmodel_", "cl_crosshair"])
        .into_iter()
        .map(|(name, value)| (name, Value::String(value)))
        .collect::<serde_json::Map<_, _>>()
        .into()
}

fn map_name(map: &str) -> bool {
    map.split_once('_').is_some_and(|(kind, rest)| {
        ["de", "cs", "ar"].contains(&kind)
            && !rest.is_empty()
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
    })
}

/// Where the game keeps a map. Distant scenery is a map of its own further
/// down, with `~` between its folders.
fn map_path(map: &str) -> Option<String> {
    let scenery = map.starts_with("prefabs~")
        && map.split('~').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        });
    (map_name(map) || scenery).then(|| map.replace('~', "/"))
}

fn loopback_host(host: &str) -> bool {
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    matches!(name, "localhost" | "127.0.0.1")
}

fn json_reply(value: Value) -> Reply {
    Reply {
        status: "200 OK",
        kind: "application/json",
        body: Body::Bytes(value.to_string().into_bytes()),
    }
}

fn error(status: &'static str, message: &str) -> Reply {
    Reply {
        status,
        kind: "application/json",
        body: Body::Bytes(json!({ "error": message }).to_string().into_bytes()),
    }
}

/// Whether a request comes from this website. Both headers are written by the
/// browser, and other websites cannot change them.
fn own_page(host: &str, origin: &str, same_origin: bool) -> bool {
    same_origin && loopback_host(host) && origin.strip_prefix("http://") == Some(host)
}

fn static_file(root: &Path, relative: &str) -> Reply {
    let relative = Path::new(relative);
    let plain = relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    let opened = plain
        .then(|| File::open(root.join(relative)).ok())
        .flatten()
        .and_then(|file| {
            Some((
                file.metadata().ok().filter(|meta| meta.is_file())?.len(),
                file,
            ))
        });
    let Some((length, file)) = opened else {
        return error("404 Not Found", "not found");
    };
    let kind = match relative.extension().and_then(|value| value.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        Some("glb") => "model/gltf-binary",
        _ => "application/octet-stream",
    };
    Reply {
        status: "200 OK",
        kind,
        body: Body::File(file, length),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn distant_scenery_stays_inside_the_maps_folder() {
        assert_eq!(map_path("de_nuke").as_deref(), Some("de_nuke"));
        assert_eq!(
            map_path("prefabs~de_nuke~de_nuke_skybox02").as_deref(),
            Some("prefabs/de_nuke/de_nuke_skybox02")
        );
        for bad in ["prefabs~..~x", "prefabs~~x", "prefabs~a/b", "other~de_nuke"] {
            assert_eq!(map_path(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_list_gets_highlights_without_their_weight() {
        let report = json!({ "highlights": [{
            "id": "7-1-9", "round": 7, "kills": 2, "score": 40, "labels": ["Quick double kill"],
            "startTick": 1, "endTick": 9, "killTicks": [3, 5], "tickRate": 64,
        }] });
        let light = highlights(&report, None);
        assert_eq!(light[0]["killTicks"], json!([3, 5]));
        assert_eq!(light[0]["with"], Value::Null);
        assert_eq!(light[0].get("tickRate"), None);
        assert_eq!(highlights(&json!({}), None), json!([]));
    }

    #[test]
    fn only_loopback_hosts_are_served() {
        assert!(loopback_host("localhost:31983"));
        assert!(loopback_host("127.0.0.1"));
        assert!(!loopback_host("evil.test:31983"));
        assert!(!loopback_host("localhost.evil.test"));
        assert!(!loopback_host(""));
    }

    #[test]
    fn only_its_own_pages_can_change_things() {
        let host = "localhost:31983";
        assert!(own_page(host, "http://localhost:31983", true));
        for (origin, same_origin) in [
            ("http://localhost:31983", false),
            ("http://localhost:3000", true),
            ("https://evil.test", true),
            ("null", true),
            ("", true),
        ] {
            assert!(!own_page(host, origin, same_origin), "{origin}");
        }
        assert!(!own_page("evil.test", "http://evil.test", true));
    }

    #[test]
    fn only_map_names_can_be_exported() {
        assert!(map_name("de_dust2"));
        assert!(map_name("cs_office"));
        for bad in ["dust2", "de_", "de_../x", "--help", "de_a b", "xx_map"] {
            assert!(!map_name(bad), "{bad}");
        }
    }

    #[test]
    fn static_files_cannot_leave_their_folder() {
        let root = std::env::temp_dir().join(format!("omarcs-static-{}", std::process::id()));
        fs::create_dir_all(root.join("web")).unwrap();
        fs::write(root.join("secret.txt"), "x").unwrap();
        fs::write(root.join("web/index.html"), "x").unwrap();
        let web = root.join("web");
        assert_eq!(static_file(&web, "index.html").status, "200 OK");
        assert_eq!(static_file(&web, "../secret.txt").status, "404 Not Found");
        assert_eq!(
            static_file(&web, &root.join("secret.txt").to_string_lossy()).status,
            "404 Not Found"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
