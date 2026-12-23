//! Finds matches on Steam's website: signs in once with the Steam phone app,
//! then reads the person's own match history for Demo links.
//!
//! The finder in `autofetch` asks here first. Without a sign-in nothing in
//! this module runs.

mod command;
mod desk;
mod history;
mod session;
mod sign_in;
mod web;

use std::collections::HashMap;
use std::fmt;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use qrcode::{Color, EcLevel, QrCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::autofetch::{self, AutoState};
use crate::storage::Store;

pub use command::{Action, run};
pub use desk::Desk;

use history::{Harvest, Listed, Reader};
use session::Vault;
use web::Web;

/// Least time between two unattended looks at the match history.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// A match needs a few minutes to show up, so looking sooner wastes a look.
pub const AFTER_MATCH: Duration = Duration::from_secs(3 * 60);
const SLOW_DOWN: TimeDelta = TimeDelta::minutes(15);
/// Steam deletes Demos after about a month.
const KEPT: TimeDelta = TimeDelta::days(35);
/// A match can get its Demo later than the matches after it.
const OVERLAP: TimeDelta = TimeDelta::days(2);
/// Space that stays free for everything else on the disk.
const RESERVE_BYTES: u64 = 10 * 1024 * 1024 * 1024;

/// Why something with Steam did not work, in words for the person reading it.
#[derive(Debug, Clone, PartialEq)]
pub enum Problem {
    SignedOut(Option<i64>),
    TooMany,
    Down(u16),
    Unavailable,
    Offline(String),
    Changed(&'static str),
    Elsewhere,
    CodeExpired,
    Refused(i64),
    Cancelled,
    Untrusted,
    Local(String),
}

impl fmt::Display for Problem {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SignedOut(None) => write!(out, "Steam has ended this sign-in. Sign in again."),
            Self::SignedOut(Some(code)) => write!(
                out,
                "Steam no longer accepts this sign-in (its answer was number {code}). Sign in again."
            ),
            Self::TooMany => write!(
                out,
                "Steam says it got too many requests. Wait 15 minutes, then try again."
            ),
            Self::Down(status) => write!(
                out,
                "Steam's website is having trouble (error {status}). Try again later."
            ),
            Self::Unavailable => write!(
                out,
                "Steam says this is not available right now. Try again in a few minutes."
            ),
            Self::Offline(detail) => write!(
                out,
                "Could not reach Steam. Check your internet connection. ({detail})"
            ),
            Self::Changed(what) => write!(
                out,
                "Steam's page is not what omarCS expects: {what}. Steam has probably changed it, and omarCS needs an update."
            ),
            Self::Elsewhere => write!(
                out,
                "Steam did not show the match history and sent omarCS to another page. Check that https://steamcommunity.com/my/gcpd/730 opens in your browser."
            ),
            Self::CodeExpired => write!(
                out,
                "The code was not approved in time. Get a new one and scan it."
            ),
            Self::Refused(5 | 15) => write!(out, "The sign-in was turned down on the phone."),
            Self::Refused(code) => {
                write!(
                    out,
                    "Steam turned down the sign-in (its answer was number {code})."
                )
            }
            Self::Cancelled => write!(out, "Sign-in cancelled."),
            Self::Untrusted => write!(
                out,
                "Steam pointed to an address omarCS does not trust, so it stopped there."
            ),
            Self::Local(detail) => write!(out, "Could not use the saved sign-in: {detail}"),
        }
    }
}

impl std::error::Error for Problem {}

impl From<std::io::Error> for Problem {
    fn from(error: std::io::Error) -> Self {
        Self::Local(error.to_string())
    }
}

fn random_hex(bytes: usize) -> Result<String, Problem> {
    let mut random = vec![0; bytes];
    File::open("/dev/urandom")?.read_exact(&mut random)?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// What the last checks found. Holds no secrets.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Findings {
    checked_at: Option<DateTime<Utc>>,
    /// Last check that read everything it wanted to.
    complete_at: Option<DateTime<Utc>>,
    wait_until: Option<DateTime<Utc>>,
    problem: String,
    without_demo: usize,
    listed: Vec<Listed>,
}

impl Findings {
    fn load(vault: &Vault) -> Self {
        std::fs::read(vault.path("history.json"))
            .ok()
            .and_then(|text| serde_json::from_slice(&text).ok())
            .unwrap_or_default()
    }

    fn save(&self, vault: &Vault) -> Result<(), Problem> {
        let text = serde_json::to_vec(self).expect("findings are always valid JSON");
        vault.write("history.json", &text)
    }

    /// Whether to leave Steam alone for now.
    fn too_soon(&self, manual: bool, now: DateTime<Utc>) -> bool {
        self.wait_until.is_some_and(|until| now < until)
            || !manual
                && self.checked_at.is_some_and(|last| {
                    // A clock set back must not stop checks for good.
                    last <= now && now - last < TimeDelta::from_std(CHECK_INTERVAL).unwrap()
                })
    }

    fn since(&self, now: DateTime<Utc>) -> DateTime<Utc> {
        let month = now - KEPT;
        self.complete_at
            .map_or(month, |last| (last - OVERLAP).max(month))
    }

    fn add(&mut self, harvest: Harvest, now: DateTime<Utc>) -> Option<Problem> {
        self.checked_at = Some(now);
        self.wait_until = None;
        self.without_demo = harvest.without_demo;
        self.problem = harvest
            .problem
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default();
        match harvest.problem {
            None => self.complete_at = Some(now),
            Some(Problem::TooMany) => self.wait_until = Some(now + SLOW_DOWN),
            _ => {}
        }
        let mut listed = harvest.listed;
        for old in self.listed.drain(..) {
            if !listed.iter().any(|new| new.url == old.url) {
                listed.push(old);
            }
        }
        let month = now - KEPT;
        listed.retain(|listed| listed.played_at.is_none_or(|played| played > month));
        listed.sort_by_key(|listed| std::cmp::Reverse(listed.played_at));
        self.listed = listed;
        harvest.problem
    }
}

/// A Demo Steam lists. Steam answers "not found" for a while after a match,
/// so a fresh one is worth asking for again and an old one is gone.
pub struct Link {
    pub url: String,
    pub fresh: bool,
}

pub enum Check {
    NotSignedIn,
    /// Steam was asked recently, or wants to be left alone.
    TooSoon(String),
    Links(Vec<Link>),
    Failed(Problem),
}

/// Whether there is a sign-in Steam should still accept.
pub fn signed_in() -> bool {
    Vault::new().load().is_some_and(|session| session.usable())
}

/// Reads the match history if it is time to. `manual` means someone asked.
pub fn check(manual: bool) -> Check {
    let pause = Duration::from_millis(700);
    let mut check = check_with(&Web::new(), &Vault::new(), manual, pause);
    if let Check::Links(links) = &mut check {
        let analysed = analysed();
        links.retain(|link| !analysed.contains_key(demo_name(&link.url)));
    }
    check
}

fn check_with(web: &Web, vault: &Vault, manual: bool, pause: Duration) -> Check {
    let Some(mut session) = vault.load().filter(|session| session.usable()) else {
        return Check::NotSignedIn;
    };
    let now = Utc::now();
    let mut findings = Findings::load(vault);
    if findings.too_soon(manual, now) {
        return Check::TooSoon(findings.problem);
    }
    let since = findings.since(now);
    let harvest = Reader {
        web,
        vault,
        session: &mut session,
        pause,
    }
    .harvest(since);
    let found = harvest
        .listed
        .iter()
        .map(|listed| Link {
            url: listed.url.clone(),
            fresh: listed.fresh(now),
        })
        .collect::<Vec<_>>();
    let problem = findings.add(harvest, now);
    // Signing out meanwhile must not leave anything behind.
    if vault.load().is_some()
        && let Err(problem) = findings.save(vault)
    {
        return Check::Failed(problem);
    }
    match problem {
        Some(problem) if found.is_empty() => Check::Failed(problem),
        _ => Check::Links(found),
    }
}

/// Refuses to fill the disk with a month of Demos, which only this source finds.
pub fn check_disk_space(folder: &Path) -> anyhow::Result<()> {
    if signed_in() && fs2::available_space(folder)? < RESERVE_BYTES {
        anyhow::bail!(
            "Stopped because less than 10 GB is free on this disk. Make some room, then try again"
        );
    }
    Ok(())
}

/// A Match Report takes its date from the Demo file. Demos fetched weeks after
/// the match get the date Steam lists, or all of them would be from today.
pub fn date_demo(demo: &Path) {
    let name = demo.file_name().unwrap_or_default().to_string_lossy();
    let played = Findings::load(&Vault::new())
        .listed
        .iter()
        .find(|listed| demo_name(&listed.url) == name)
        .and_then(|listed| listed.played_at);
    if let Some(played) = played {
        let _ = File::options()
            .append(true)
            .open(demo)
            .and_then(|file| file.set_modified(played.into()));
    }
}

/// Demos that already have a Match Report: their file name and match id.
/// Nobody needs these downloaded again, whichever way they were found.
fn analysed() -> HashMap<String, String> {
    Store::open(None)
        .and_then(|store| store.demo_files())
        .unwrap_or_default()
        .into_iter()
        .collect()
}

/// `003_1.dem` from a link, an archive or a file.
fn demo_name(name: &str) -> &str {
    let name = name.rsplit('/').next().unwrap_or(name);
    name.strip_suffix(".bz2").unwrap_or(name)
}

/// Every match found, with what became of its Demo.
fn demos(findings: &Findings, state: &AutoState, analysed: &HashMap<String, String>) -> Vec<Value> {
    findings
        .listed
        .iter()
        .map(|listed| {
            let name = demo_name(&listed.url);
            let (step, detail) = fate(name, listed.fresh(Utc::now()), state, analysed);
            json!({
                "name": name,
                "mode": listed.mode,
                "map": listed.map,
                "playedAt": listed.played_at,
                "state": step,
                "detail": detail,
                "match": analysed.get(name),
            })
        })
        .collect()
}

fn fate(
    name: &str,
    fresh: bool,
    state: &AutoState,
    analysed: &HashMap<String, String>,
) -> (&'static str, String) {
    let same = |other: &String| demo_name(other) == name;
    let on_a_demo = ["downloading", "decompressing", "parsing"].contains(&&*state.status);
    if on_a_demo && same(&state.current) && state.working() {
        return ("working", step_words(&state.status).to_owned());
    }
    if analysed.contains_key(name) {
        return ("ready", "In your matches".to_owned());
    }
    if state.queue.iter().any(same) {
        return ("waiting", "Waiting its turn".to_owned());
    }
    if let Some(skipped) = state.skipped.iter().find(|skipped| same(&skipped.name)) {
        return ("skipped", skip_words(&skipped.reason, fresh).to_owned());
    }
    if state.known_urls.iter().any(same) {
        return (
            "skipped",
            "Skipped, omarCS already knew this one from before".to_owned(),
        );
    }
    ("waiting", "Not downloaded yet".to_owned())
}

fn step_words(status: &str) -> &'static str {
    match status {
        "polling" => "Reading your match history",
        "queued" => "Getting ready to download",
        "downloading" => "Downloading",
        "decompressing" => "Unpacking",
        "parsing" => "Reading the demo",
        "in-game" => "Waiting until your match is over",
        "paused" => "Paused while you play",
        _ => "",
    }
}

fn skip_words(reason: &str, fresh: bool) -> &str {
    if reason.contains("http status: 404") || reason.contains("http status: 410") {
        if fresh {
            "Steam has not uploaded the demo yet, try again in a few minutes"
        } else {
            "Skipped, Steam has already deleted the demo"
        }
    } else if reason.starts_with("damaged download") {
        "Skipped, the downloaded file was damaged"
    } else if reason.starts_with("parser exited") {
        "Skipped, omarCS could not read this demo"
    } else {
        reason
    }
}

/// The dark squares of a code for the phone camera, row by row.
fn code_squares(text: &str) -> (usize, Vec<bool>) {
    QrCode::with_error_correction_level(text, EcLevel::L).map_or_else(
        |_| (0, Vec::new()),
        |code| {
            let squares = code.to_colors();
            (
                code.width(),
                squares.iter().map(|color| *color == Color::Dark).collect(),
            )
        },
    )
}

/// What to show about a running or finished fetch.
fn fetch_status(state: &AutoState) -> (bool, &'static str) {
    if autofetch::refresh_requested() && !state.working() {
        let step = match state.status.as_str() {
            "in-game" | "paused" => step_words("in-game"),
            _ => "Starting",
        };
        return (true, step);
    }
    (state.working(), step_words(&state.status))
}

#[cfg(test)]
mod tests;
