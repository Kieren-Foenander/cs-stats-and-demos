//! What the public website calls inside the visitor's browser, from a worker of
//! its own (web/src/public/engine.js). One Demo and one map are open at a time.
//!
//! The page asks for room, writes into it and hands it over. Replies start with
//! what they are and how long they are, four bytes each.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::answers::{self, Answer};
use crate::bunzip;
use crate::columns::Columns;
use crate::game::world::World;
use crate::game::{self, install::Install};
use crate::geometry::Mesh;
use crate::insights::{self, MatchInsights, odds::Odds, view};
use crate::loaded::{self, LoadedMatch};
use crate::match_facts::MatchFacts;
use crate::movie::{cut, files, library, mcp, montage, web};
use crate::report::{self, ReportMeta};
use crate::{load, metrics, parser_adapter};

struct Open {
    checksum: String,
    loaded: LoadedMatch,
}

/// The lists of a map and of the scenery around it, until the page takes them.
type Lists = [Vec<Vec<u8>>; 2];

thread_local! {
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
    static MAP: RefCell<Lists> = const { RefCell::new([Vec::new(), Vec::new()]) };
    /// The CS2 folder the visitor picked.
    static GAME: Install = Install::new(PathBuf::new());
}

const PROBLEM: u32 = 0;
const JSON: u32 = 1;
const BYTES: u32 = 2;

/// Room for a file the page is about to hand over.
#[unsafe(no_mangle)]
pub extern "C" fn room(length: usize) -> *mut u8 {
    Box::into_raw(vec![0_u8; length].into_boxed_slice()).cast()
}

/// Takes a file back out of its room.
///
/// # Safety
/// `at` must come from [`room`] with the same length, and be handed over once.
unsafe fn take(at: *mut u8, length: usize) -> Vec<u8> {
    // SAFETY: the page hands over exactly what `room` gave it.
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, length)) }.into_vec()
}

fn reply(answer: Result<Answer>) -> *mut u8 {
    let (kind, body) = match answer {
        Ok(Answer::Json(value)) => (JSON, value.to_string().into_bytes()),
        Ok(Answer::Bytes(bytes)) => (BYTES, bytes),
        Err(problem) => (PROBLEM, format!("{problem:#}").into_bytes()),
    };
    let mut whole = Vec::with_capacity(body.len() + 8);
    whole.extend(kind.to_le_bytes());
    whole.extend((body.len() as u32).to_le_bytes());
    whole.extend(body);
    Box::into_raw(whole.into_boxed_slice()).cast()
}

/// Gives the memory of a reply back once the page has read it.
///
/// # Safety
/// `at` must be a reply that was not given back before.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn done(at: *mut u8) {
    // SAFETY: every reply starts with the length of its body.
    unsafe {
        let length = at.add(4).cast::<u32>().read_unaligned() as usize + 8;
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            at, length,
        )));
    }
}

macro_rules! calls {
    ($($(#[$about:meta])* $name:ident => $act:expr;)*) => {$(
        $(#[$about])*
        ///
        /// # Safety
        /// `at` and `length` must be a room that was not handed over before.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $name(at: *mut u8, length: usize) -> *mut u8 {
            // SAFETY: the same promise as the caller's.
            let given = unsafe { take(at, length) };
            let act: fn(Vec<u8>) -> Result<Answer> = $act;
            reply(act(given))
        }
    )*};
}

calls! {
    /// Reads a Demo, packed or not, and says who played in it.
    read_demo => |file| read(file).map(Answer::Json);
    /// Unpacks a Demo that came packed in one piece.
    unpacked => |file| whole(file).map(Answer::Bytes);
    /// The same as `read_demo` for a Demo that the Blood parser has read: its
    /// checksum in 64 letters, then the file of facts.
    read_facts => |given| {
        OPEN.set(None);
        let (checksum, file) = given.split_at_checked(64).context("no facts")?;
        let facts = load::facts(&Columns::read(file)?)?;
        let checksum = std::str::from_utf8(checksum)?.to_owned();
        drop(given);
        opened(checksum, facts).map(Answer::Json)
    };
    /// Unpacks the bzip2 blocks that start in the first bytes of a piece; the
    /// first four say how many bytes that is.
    unpack => |given| {
        let (own, piece) = given.split_first_chunk().context("nothing to unpack")?;
        bunzip::blocks(piece, u32::from_le_bytes(*own) as usize).map(Answer::Bytes)
    };
    /// `{steamId, playedAt, name}`: makes the Match Report for one of the players.
    see_as => |given| {
        let wish = serde_json::from_slice::<Wish>(&given)?;
        with(|open| see(open, wish).map(Answer::Json))
    };
    /// Everything else about the open match, by the address the desktop
    /// website uses for it, without the `/api/matches/<id>/`.
    ask => |given| {
        let address = std::str::from_utf8(&given)?;
        let (path, query) = address.split_once('?').unwrap_or((address, ""));
        let what = path.split('/').collect::<Vec<_>>();
        with(|open| answers::about(&open.loaded, &what, query))
    };
    /// The insights of every match by id: what they say about the player together.
    coach => |given| {
        let matches = serde_json::from_slice::<BTreeMap<String, MatchInsights>>(&given)?;
        let matches = matches.into_iter().map(|(id, it)| (id, Arc::new(it))).collect::<BTreeMap<_, _>>();
        let odds = Odds::learn(matches.values().map(Arc::as_ref));
        let ones = matches
            .iter()
            .map(|(id, insights)| (id.clone(), view::one(insights, &odds)))
            .collect::<serde_json::Map<_, _>>();
        Ok(Answer::Json(json!({ "all": view::all(&matches, &odds), "ones": ones })))
    };
    /// A picture or a radar of the game, by the address the desktop website
    /// uses for it, without the `/api/`.
    game => |given| {
        let address = std::str::from_utf8(&given)?;
        GAME.with(|game| Ok(match address.split('/').collect::<Vec<_>>()[..] {
            ["texture", map, largest, ref name @ ..] => {
                Answer::Bytes(game.texture(map, largest, &name.join("/"))?.bytes)
            }
            ["icon", folder, name] => Answer::Bytes(game.icon(folder, name)?.bytes),
            ["art", map, height, view] => Answer::Bytes(game.art(map, height, view)?.bytes),
            ["figure", name] => Answer::Bytes(game.figure(name)?),
            ["sound", ref name @ ..] => Answer::Bytes(game.sound(&name.join("/"))?),
            ["radar", map] => Answer::Json(game.radar(map)?),
            ["names", ref folder @ ..] => Answer::Json(json!(game.names(&folder.join("/"))?)),
            _ => bail!("nothing in the game is called {address}"),
        }))
    };
    /// `{files, matches}`: what the page has kept of movies, and which matches
    /// there are. Matches can be told again at any time.
    movies_open => |given| {
        let given = serde_json::from_slice::<Movies>(&given)?;
        if let Some(files) = given.files {
            files::fill(files);
        }
        loaded::know(given.matches);
        Ok(Answer::Json(json!({})))
    };
    /// A message of the Model Context Protocol, and the answer to it. `files`
    /// are the ones it changed.
    agent => |given| {
        let message = serde_json::from_slice(&given)?;
        let answer = mcp::answer(&message);
        Ok(Answer::Json(json!({ "answer": answer, "files": files::news() })))
    };
    /// What the pages ask about movies: `""` for all, or the id of one.
    movies => |given| {
        Ok(Answer::Json(match std::str::from_utf8(&given)? {
            "" => web::list()?,
            id => web::one(id)?,
        }))
    };
    /// `[id, status, kept]`: how far a movie is, and the names of the files of
    /// it, such as its video, that the page has kept since.
    movie_status => |given| {
        let (id, status, kept) = serde_json::from_slice::<(String, library::Status, Vec<String>)>(&given)?;
        library::set_status(&id, &status)?;
        for name in kept {
            files::write(&library::folder(&id)?.join(name), b"")?;
        }
        Ok(Answer::Json(json!({ "files": files::news() })))
    };
    /// Takes a movie or a montage away.
    movie_remove => |id| {
        files::remove(&library::folder(std::str::from_utf8(&id)?)?);
        Ok(Answer::Json(json!({ "files": files::news() })))
    };
    /// `[id, about]`: a song the visitor added, and where its beats are.
    song_keep => |given| {
        let (id, about) = serde_json::from_slice::<(String, Value)>(&given)?;
        library::keep_song(&id, &about)?;
        Ok(Answer::Json(json!({ "files": files::news() })))
    };
    /// Takes a song of the visitor away.
    song_remove => |id| {
        library::remove_song(std::str::from_utf8(&id)?)?;
        Ok(Answer::Json(json!({ "files": files::news() })))
    };
    /// `[match, address]`: the same as `ask` for the matches of movies.
    movie_ask => |given| {
        let (id, address) = serde_json::from_slice::<(String, String)>(&given)?;
        let (path, query) = address.split_once('?').unwrap_or((&address, ""));
        answers::about(&*mcp::open(&id)?, &path.split('/').collect::<Vec<_>>(), query)
    };
    /// A movie or a montage by its id, ready to be filmed.
    film => |id| reels(std::str::from_utf8(&id)?).map(Answer::Json);
    /// Reads a map, and says how it and the scenery around it are drawn.
    open_map => |given| {
        // The one before goes first, as with Demos.
        MAP.set(Lists::default());
        let (map, scenery) = GAME.with(|game| game.world(std::str::from_utf8(&given)?))?;
        let told = json!({
            "map": told(&map)?,
            "scenery": scenery.as_ref().map(told).transpose()?,
        });
        MAP.set([map.lists, scenery.map(|it| it.lists).unwrap_or_default()]);
        Ok(Answer::Json(told))
    };
    /// `[scenery, index]`: one list of the open map. Each can be taken once, so
    /// that a map is not in memory twice.
    map_list => |given| {
        let (scenery, index) = serde_json::from_slice::<(bool, usize)>(&given)?;
        MAP.with_borrow_mut(|lists| {
            let list = lists[usize::from(scenery)].get_mut(index).context("the map has no such list")?;
            Ok(Answer::Bytes(std::mem::take(list)))
        })
    };
}

/// The walls of a map in the visitor's CS2.
pub fn walls(map: &str) -> Result<Mesh> {
    GAME.with(|game| game.walls(map))
}

fn told(world: &World) -> Result<Value> {
    let lists = world.lists.iter().map(Vec::len).collect::<Vec<_>>();
    Ok(json!({ "description": world.description, "lists": lists }))
}

#[derive(Deserialize)]
struct Movies {
    files: Option<BTreeMap<String, (u64, String)>>,
    matches: Vec<Value>,
}

/// Everything the page needs for filming: one reel after another, when each
/// begins, and the music over all of them.
fn reels(id: &str) -> Result<Value> {
    if library::is_montage(id) {
        let film = montage::plan(&library::open_montage(id)?)?;
        return Ok(json!({
            "seconds": film.seconds,
            "music": film.score.as_ref().map(|score| &score.files),
            "parts": film.score.as_ref().map(|score| &score.parts),
            "starts": film.starts,
            "reels": film.clips.iter().map(|cut| &cut.reel).collect::<Vec<_>>(),
        }));
    }
    let script = library::open(id)?;
    let reel = cut::plan(&script, &*mcp::open(&script.match_id)?)?.reel;
    Ok(json!({
        "seconds": reel.seconds,
        "music": reel.music.as_ref().map(|music| &music.files),
        "parts": null,
        "starts": [0.0],
        "reels": [reel],
    }))
}

fn with(act: impl FnOnce(&mut Open) -> Result<Answer>) -> Result<Answer> {
    OPEN.with_borrow_mut(|open| act(open.as_mut().context("no Demo is open")?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Wish {
    steam_id: String,
    played_at: String,
    name: String,
}

fn read(file: Vec<u8>) -> Result<Value> {
    // The one before goes first: two Demos may not fit in a browser's memory.
    OPEN.set(None);
    let demo = whole(file)?;
    // Chromium runs the first call of a function in slow code, so there are many.
    let mut hasher = Sha256::new();
    for piece in demo.chunks(1 << 16) {
        hasher.update(piece);
    }
    let checksum = format!("{:x}", hasher.finalize());
    let parsed = parser_adapter::parse_bytes(&demo, true)?;
    drop(demo);
    opened(checksum, MatchFacts::from_output(parsed.output))
}

/// Keeps a match open and says who played in it.
fn opened(checksum: String, facts: MatchFacts) -> Result<Value> {
    let player = facts
        .players
        .first()
        .context("nobody played in this Demo")?
        .steam_id;
    let about = json!({
        "id": &checksum[..16],
        "map": facts.map,
        "players": facts.players.iter().map(|player| {
            let numbers = metrics::calculate(&facts, player.steam_id);
            json!({
                "steamId": player.steam_id.0.to_string(),
                "name": player.name,
                "kills": numbers.kills,
                "deaths": numbers.deaths,
                "rating": numbers.rating,
                "won": numbers.result,
            })
        }).collect::<Vec<_>>(),
    });
    OPEN.set(Some(Open {
        checksum,
        loaded: LoadedMatch {
            facts,
            player,
            mesh: None,
        },
    }));
    Ok(about)
}

/// Valve packs Demos with bzip2, FACEIT with gzip or Zstandard.
fn whole(file: Vec<u8>) -> Result<Vec<u8>> {
    let mut demo = Vec::new();
    let read = match file[..] {
        [b'B', b'Z', b'h', ..] => {
            demo.reserve(file.len() * 2);
            bzip2::read::MultiBzDecoder::new(file.as_slice()).read_to_end(&mut demo)
        }
        [0x1f, 0x8b, ..] => {
            demo.reserve(file.len() * 2);
            flate2::read::MultiGzDecoder::new(file.as_slice()).read_to_end(&mut demo)
        }
        [0x28, 0xb5, 0x2f, 0xfd, ..] => {
            return game::unzstd(&file, file.len() * 2);
        }
        _ => return Ok(file),
    };
    read.context("this packed Demo is damaged")?;
    Ok(demo)
}

fn see(open: &mut Open, wish: Wish) -> Result<Value> {
    let Open { checksum, loaded } = open;
    let facts = &loaded.facts;
    loaded.player = metrics::resolve_player(facts, &wish.steam_id)?;
    // Without CS2 nobody knows what was behind a wall.
    if loaded.mesh.is_none() {
        loaded.mesh = GAME.with(|game| game.walls(&facts.map)).ok();
    }
    let mesh = loaded.mesh.as_ref();
    let insights = insights::calculate(facts, loaded.player, mesh);
    let meta = ReportMeta {
        path: wish.name,
        checksum: checksum.clone(),
        played_at: wish.played_at,
    };
    let mut report = json!(report::assemble(facts, loaded.player, meta, mesh));
    let headline = answers::headline(report.clone(), Some(&insights));
    report["highlights"] = answers::highlights(&report, Some(&insights));
    Ok(json!({ "report": report, "headline": headline, "insights": insights }))
}
