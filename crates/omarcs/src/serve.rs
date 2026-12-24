//! Local website: match history, duels and the data behind the 3D viewer.
//!
//! Listens on loopback only. Requests must name a loopback host, so another
//! website cannot reach it by rebinding its own DNS name. By itself it only
//! writes the 3D models, exported the first time a map is opened, and the
//! insights it draws from each Demo. Textures are read from the local CS2
//! install as they are asked for. Signing in to Steam and fetching matches
//! are POST requests, taken from its own pages only.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use crate::duels::{self, Timeline};
use crate::game_files::{self, Archive};
use crate::geometry;
use crate::insights::library::Library;
use crate::insights::odds::Odds;
use crate::insights::{MatchInsights, view};
use crate::loaded::{LoadedMatch, report};
use crate::movie::render::Studio;
use crate::movie::web as movies;
use crate::storage::Store;
use crate::{autofetch, config, steam};

/// Parsed Demos kept in memory. One is roughly 100 MB.
const CACHED_MATCHES: usize = 3;
const MAX_HEADER_BYTES: u64 = 32 * 1024;
/// Exported models live in a folder of this name, so a new format starts afresh.
const SCENE_FORMAT: &str = "v2";

/// The largest thing a page may send: one uncompressed 4K picture and a bit.
const MAX_BODY_BYTES: u64 = 40 * 1024 * 1024;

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
    /// Held while music is taken out of the game, so nothing is taken twice.
    tuning: Mutex<()>,
    archives: Mutex<HashMap<PathBuf, (SystemTime, Arc<Archive>)>>,
    /// Reads Demos in the background, which a movie in the making can do without.
    insights: LazyLock<Arc<Library>>,
    steam: Arc<steam::Desk>,
    /// Where the pictures of a movie go while one is being made.
    studio: Option<Arc<Studio>>,
}

enum Export {
    Running,
    Failed(String),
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

/// The built website, next to the program's source.
pub fn web_root() -> PathBuf {
    std::env::var_os("OMARCS_WEB_ROOT").map_or_else(
        || PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/dist")),
        PathBuf::from,
    )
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
    listen(&listener, options.web_root, None);
    Ok(0)
}

/// Answers requests for as long as the program runs.
pub fn listen(listener: &TcpListener, web_root: PathBuf, studio: Option<Arc<Studio>>) {
    let working = studio.is_none();
    let site = Arc::new(Site {
        web_root,
        asset_root: asset_root(),
        matches: Mutex::default(),
        exports: Mutex::default(),
        exporting: Mutex::default(),
        tuning: Mutex::default(),
        archives: Mutex::default(),
        insights: LazyLock::new(Library::open),
        steam: Arc::default(),
        studio,
    });
    if working {
        LazyLock::force(&site.insights);
    }
    for stream in listener.incoming().flatten() {
        let site = Arc::clone(&site);
        thread::spawn(move || {
            let _ = site.handle(stream);
        });
    }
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
        let mut sent = 0;
        let mut wanted = String::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line)? == 0 || line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("host") {
                    host = value.trim().to_owned();
                } else if name.eq_ignore_ascii_case("content-length") {
                    sent = value.trim().parse::<u64>().unwrap_or(0);
                } else if name.eq_ignore_ascii_case("range") {
                    wanted = value.trim().to_owned();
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
                if !own_page(&host, &origin, same_origin) {
                    error("403 Forbidden", "only this website may ask for that")
                } else if sent > MAX_BODY_BYTES {
                    error("413 Content Too Large", "that is too much at once")
                } else {
                    let mut body = Vec::with_capacity(sent as usize);
                    reader.set_limit(sent);
                    reader.read_to_end(&mut body)?;
                    self.act(target, &body)
                }
            }
            _ => error("405 Method Not Allowed", "this address can only be read"),
        };
        let length = match &reply.body {
            Body::Bytes(bytes) => bytes.len() as u64,
            Body::File(_, length) => *length,
        };
        // Browsers only let people skip through a video that comes in pieces.
        let piece = match &reply.body {
            Body::File(..) => byte_range(&wanted, length),
            Body::Bytes(_) => None,
        };
        let (status, extra) = match &piece {
            Some(range) => (
                "206 Partial Content",
                format!(
                    "Content-Range: bytes {}-{}/{length}\r\n",
                    range.start,
                    range.end - 1
                ),
            ),
            None => (reply.status, String::new()),
        };
        let piece = piece.unwrap_or(0..length);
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
            "HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\n{extra}Cache-Control: {keep}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
            reply.kind,
            piece.end - piece.start
        )?;
        match reply.body {
            Body::Bytes(bytes) => stream.write_all(&bytes)?,
            Body::File(mut file, _) => {
                file.seek(SeekFrom::Start(piece.start))?;
                std::io::copy(&mut file.take(piece.end - piece.start), &mut stream)?;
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
            ["api", "matches", id, "walls", between] => self.walls(id, between),
            ["api", "matches", id, "replay"] => self.load(id).map(|loaded| {
                json_reply(loaded.facts.replay.overview(&loaded.facts, loaded.player))
            }),
            ["api", "matches", id, "replay", round] => self.replay_round(id, round),
            ["api", "insights"] => Ok(json_reply(self.insights())),
            ["api", "insights", "progress"] => Ok(json_reply(json!(self.insights.progress()))),
            ["api", "insights", id] => self.match_insights(id).map(json_reply),
            ["api", "movies"] => movies::list().map(json_reply),
            ["api", "movies", id] => movies::one(id).map(json_reply),
            ["api", "movies", id, file @ ("movie.mp4" | "poster.jpg")] => {
                match movies::folder(id) {
                    Ok(folder) => return static_file(&folder, file),
                    Err(problem) => Err(problem),
                }
            }
            ["api", "highlights"] => movies::highlights(query).map(json_reply),
            ["api", "studio", "reel"] => self
                .studio
                .as_ref()
                .map(|studio| json_reply(studio.reel()))
                .context("no movie is being made here"),
            ["api", "studio", "music", number] => {
                match self.studio.as_ref().and_then(|it| it.music(number)) {
                    Some(path) => return whole_file(path),
                    None => Err(anyhow!("the movie does not have that music")),
                }
            }
            ["api", "steam"] => Ok(json_reply(self.steam.status())),
            ["api", "settings"] => Ok(json_reply(game_look())),
            ["api", "scene", map] => self.scene(map).map(json_reply),
            ["api", "texture", map, largest, name @ ..] => {
                self.texture(map, largest, &name.join("/"))
            }
            ["api", "radar", map] => self.radar(map).map(json_reply),
            ["api", "music"] => self.music(None).map(json_reply),
            ["api", "music", kit] => self.music(Some(kit)).map(json_reply),
            ["api", "icon", folder, name] => self.icon(folder, name),
            ["api", "art", map, height, view] => self.art(map, height, view),
            ["assets", rest @ ..] => return static_file(&self.asset_root, &rest.join("/")),
            [""] => return static_file(&self.web_root, "index.html"),
            rest => return static_file(&self.web_root, &rest.join("/")),
        };
        result.unwrap_or_else(|problem| error("404 Not Found", &format!("{problem:#}")))
    }

    /// Requests that change something. They only reach this point from a page of
    /// this very website.
    fn act(&self, target: &str, body: &[u8]) -> Reply {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let segments = path.trim_matches('/').split('/').collect::<Vec<_>>();
        let result = match segments.as_slice() {
            ["api", "steam", action @ ..] => self.steam.act(&action.join("/")),
            ["api", "studio", what @ ..] => self
                .studio
                .as_ref()
                .context("no movie is being made here")
                .and_then(|studio| studio.take(what, body)),
            ["api", "movies", what @ ..] => movies::act(what, query, body),
            _ => return error("404 Not Found", "there is no such action"),
        };
        result
            .map(json_reply)
            .unwrap_or_else(|problem| error("400 Bad Request", &format!("{problem:#}")))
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
        let mut report = report(id)?;
        let insights = self.insights.all();
        report["highlights"] = highlights(&report, insights.get(id).map(Arc::as_ref));
        Ok(report)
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
        let loaded = Arc::new(LoadedMatch::open(id)?);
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

    /// How much walls muffle sounds, one byte each. `between` is base64 of where every
    /// sound is and who hears it: six whole numbers of two bytes.
    fn walls(&self, id: &str, between: &str) -> Result<Reply> {
        let places = BASE64_URL_SAFE_NO_PAD
            .decode(between)
            .context("cannot read the places")?;
        let loaded = self.load(id)?;
        let muffled = places
            .chunks_exact(12)
            .map(|place| {
                let value = |index: usize| {
                    f32::from(i16::from_le_bytes([place[index * 2], place[index * 2 + 1]]))
                };
                let [source, ear] = [0, 3].map(|first| [0, 1, 2].map(|axis| value(first + axis)));
                loaded
                    .mesh
                    .as_ref()
                    .map_or(0.0, |mesh| mesh.muffled(source, ear))
            })
            .map(|share| (share * 255.0) as u8)
            .collect();
        Ok(Reply {
            status: "200 OK",
            kind: "application/octet-stream",
            body: Body::Bytes(muffled),
        })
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
            ("ragdoll.json".to_owned(), "../pak01_dir.vpk".to_owned()),
            ("defuse.glb".to_owned(), "../pak01_dir.vpk".to_owned()),
            ("sounds.json".to_owned(), "../pak01_dir.vpk".to_owned()),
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
        let output = tool(&self.web_root, &self.asset_root, "assets.mjs", &[map])?;
        if self.asset_root.join(format!("{map}.json")).is_file() && output.status.success() {
            return Ok(());
        }
        Err(complaint(&output))
    }

    /// The music kits CS2 has, or the pieces of one, which are taken out of the
    /// game the first time someone wants them. They stay on this computer.
    fn music(&self, kit: Option<&str>) -> Result<Value> {
        if kit.is_some_and(|kit| !music_kit(kit)) {
            return Err(anyhow!("there is no such music kit"));
        }
        let _turn = self.tuning.lock().unwrap_or_else(|lock| lock.into_inner());
        music_tool(
            &self.web_root,
            &self.asset_root,
            &kit.into_iter().collect::<Vec<_>>(),
        )?;
        let made = kit.map_or("music/music.json".to_owned(), |kit| {
            format!("music/{kit}/kit.json")
        });
        let text = fs::read_to_string(self.asset_root.join(made))?;
        Ok(serde_json::from_str(&text)?)
    }
}

/// Runs one of the website's tools, which read the game's files.
pub fn tool(web_root: &Path, assets: &Path, name: &str, wanted: &[&str]) -> Result<Output> {
    let project = web_root
        .parent()
        .filter(|folder| folder.join("node_modules").is_dir())
        .context("the web folder is not set up. Run `bun install` in web/, then reload")?;
    Command::new("bun")
        .arg(format!("tools/{name}"))
        .args(wanted)
        .current_dir(project)
        .env(
            "OMARCS_VRF",
            autofetch::vrf_root().join("Source2Viewer-CLI"),
        )
        .env("OMARCS_ASSETS", assets)
        .stdin(Stdio::null())
        .output()
        .context("could not run Bun, which reads the game's files")
}

/// Does something with the game's music, which stays on this computer.
pub fn music_tool(web_root: &Path, assets: &Path, wanted: &[&str]) -> Result<()> {
    let output = tool(web_root, assets, "music.mjs", wanted)?;
    if !output.status.success() {
        return Err(complaint(&output));
    }
    Ok(())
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

/// The first thing a tool said went wrong.
fn complaint(output: &Output) -> anyhow::Error {
    let said = [output.stderr.as_slice(), &output.stdout].concat();
    let said = String::from_utf8_lossy(&said);
    let reason = said.lines().map(str::trim).find(|line| !line.is_empty());
    anyhow!(
        "{}",
        reason.unwrap_or("the export stopped without saying why")
    )
}

pub fn music_kit(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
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

/// A file from anywhere, for paths that no page has a say in.
fn whole_file(path: &Path) -> Reply {
    match (
        path.parent(),
        path.file_name().and_then(|name| name.to_str()),
    ) {
        (Some(folder), Some(name)) => static_file(folder, name),
        _ => error("404 Not Found", "not found"),
    }
}

/// The part of a file asked for with `bytes=from-to`, if that makes sense.
fn byte_range(wanted: &str, length: u64) -> Option<std::ops::Range<u64>> {
    let (from, to) = wanted.strip_prefix("bytes=")?.split_once('-')?;
    let range = if from.is_empty() {
        length.saturating_sub(to.parse().ok()?)..length
    } else {
        let last = to.parse::<u64>().unwrap_or(u64::MAX);
        from.parse().ok()?..last.saturating_add(1).min(length)
    };
    (range.start < range.end).then_some(range)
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
        Some("mp4") => "video/mp4",
        Some("jpg") => "image/jpeg",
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

    #[test]
    fn videos_come_in_pieces() {
        assert_eq!(byte_range("bytes=0-", 10), Some(0..10));
        assert_eq!(byte_range("bytes=2-4", 10), Some(2..5));
        assert_eq!(byte_range("bytes=-3", 10), Some(7..10));
        for nonsense in ["", "bytes=10-", "bytes=5-2", "bytes=a-b", "lines=1-2"] {
            assert_eq!(byte_range(nonsense, 10), None);
        }
    }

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
    fn music_kits_are_plain_names() {
        assert!(music_kit("valve_cs2_01"));
        for bad in ["", "../x", "a-b", "--help"] {
            assert!(!music_kit(bad), "{bad}");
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
