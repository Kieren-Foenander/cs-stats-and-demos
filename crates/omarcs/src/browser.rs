//! What the public website calls inside the visitor's browser, from a worker of
//! its own (web/src/public/engine.js). One Demo is open at a time.
//!
//! The page asks for room, writes into it and hands it over. Replies start with
//! what they are and how long they are, four bytes each.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::io::Read;
use std::sync::Arc;

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::answers::{self, Answer};
use crate::insights::{self, MatchInsights, odds::Odds, view};
use crate::loaded::LoadedMatch;
use crate::match_facts::MatchFacts;
use crate::report::{self, ReportMeta};
use crate::{metrics, parser_adapter};

struct Open {
    checksum: String,
    loaded: LoadedMatch,
}

thread_local! {
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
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
    let demo = unpack(file)?;
    let checksum = format!("{:x}", Sha256::digest(&demo));
    let parsed = parser_adapter::parse_bytes(&demo, true)?;
    drop(demo);
    let facts = MatchFacts::from_output(parsed.output);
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

/// Valve packs Demos with bzip2.
fn unpack(file: Vec<u8>) -> Result<Vec<u8>> {
    if !file.starts_with(b"BZh") {
        return Ok(file);
    }
    let mut demo = Vec::with_capacity(file.len() * 2);
    bzip2::read::MultiBzDecoder::new(file.as_slice())
        .read_to_end(&mut demo)
        .context("this packed Demo is damaged")?;
    Ok(demo)
}

fn see(open: &mut Open, wish: Wish) -> Result<Value> {
    let Open { checksum, loaded } = open;
    let facts = &loaded.facts;
    loaded.player = metrics::resolve_player(facts, &wish.steam_id)?;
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
