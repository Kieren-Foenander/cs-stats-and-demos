//! `omarcs steam …` in a terminal.

use std::io::{IsTerminal, Write, stdout};
use std::thread;
use std::time::Duration;

use anyhow::{Result, bail};
use chrono::{DateTime, Local};
use clap::Subcommand;
use serde_json::Value;

use super::session::Vault;
use super::sign_in::{self, Stage};
use super::web::Web;
use super::{Findings, analysed, code_squares, demos, fetch_status, signed_in};
use crate::autofetch;

#[derive(Subcommand)]
pub enum Action {
    /// Sign in by scanning a code with the Steam app on your phone.
    Login,
    /// Say whether omarCS is signed in and how the last check went.
    Status,
    /// Forget the sign-in and everything read with it.
    Logout,
    /// Look for new matches now and download them.
    Fetch,
}

pub fn run(action: Action) -> Result<u8> {
    match action {
        Action::Login => login(),
        Action::Status => status(),
        Action::Logout => {
            Vault::new().clear()?;
            println!(
                "Signed out. To end the sign-in at Steam as well, remove omarCS under Authorized Devices in the Steam app."
            );
            Ok(0)
        }
        Action::Fetch => fetch(),
    }
}

fn login() -> Result<u8> {
    let mut drawn = 0;
    let mut show = |stage: Stage| match stage {
        Stage::Scan(url) => {
            let code = half_blocks(url);
            // Draw a replacement over the old code instead of below it.
            if drawn > 0 && stdout().is_terminal() {
                print!("\x1b[{drawn}A\x1b[J");
            }
            println!("Scan this with the Steam app on your phone (Steam Guard, scan a code):\n");
            println!("{code}\n{url}\n\nWaiting for your phone…");
            drawn = code.lines().count() + 6;
            let _ = stdout().flush();
        }
        Stage::Approve => println!("Scanned. Approve it on your phone…"),
        Stage::Finishing => println!("Approved, finishing…"),
    };
    let left_over = sign_in::run(&Web::new(), &Vault::new(), &mut show, &|| true)?;
    if let Some(problem) = left_over {
        println!("Signed in, but Steam's website did not let omarCS in yet: {problem}");
        return Ok(1);
    }
    println!("Signed in. Run `omarcs steam fetch` to get your matches.");
    Ok(0)
}

/// Two rows of squares per line, light on dark, with the border phones need.
fn half_blocks(text: &str) -> String {
    const BORDER: usize = 4;
    let (width, squares) = code_squares(text);
    let inside = BORDER..BORDER + width;
    let light = |x: usize, y: usize| {
        !(inside.contains(&x) && inside.contains(&y) && squares[(y - BORDER) * width + x - BORDER])
    };
    let full = width + 2 * BORDER;
    let mut lines = String::new();
    for y in (0..full).step_by(2) {
        lines.push_str("\x1b[97;40m");
        for x in 0..full {
            lines.push(match (light(x, y), light(x, y + 1)) {
                (true, true) => '█',
                (true, false) => '▀',
                (false, true) => '▄',
                (false, false) => ' ',
            });
        }
        lines.push_str("\x1b[0m\n");
    }
    lines
}

fn moment(time: DateTime<chrono::Utc>) -> String {
    time.with_timezone(&Local)
        .format("%-d %b %Y %H:%M")
        .to_string()
}

fn status() -> Result<u8> {
    let vault = Vault::new();
    let Some(session) = vault.load() else {
        println!("Not signed in. Run `omarcs steam login`.");
        return Ok(0);
    };
    if session.usable() {
        println!("Signed in as {} ({}).", session.account, session.steam_id);
        if let Some(end) = session
            .expires_at()
            .and_then(|end| DateTime::from_timestamp(end, 0))
        {
            println!("Steam asks for a new sign-in after {}.", moment(end));
        }
    } else {
        println!("Steam has ended the sign-in. Run `omarcs steam login` again.");
    }
    let findings = Findings::load(&vault);
    match findings.checked_at {
        Some(time) => println!(
            "Last looked for matches on {}, {} with a demo in the last weeks.",
            moment(time),
            findings.listed.len()
        ),
        None => println!("Has not looked for matches yet."),
    }
    if !findings.problem.is_empty() {
        println!("Last problem: {}", findings.problem);
    }
    Ok(0)
}

fn fetch() -> Result<u8> {
    if !signed_in() {
        bail!("Not signed in to Steam. Run `omarcs steam login` first.");
    }
    let before = analysed();
    let work = thread::spawn(autofetch::fetch_now);
    let mut said = String::new();
    loop {
        let finished = work.is_finished();
        let state = autofetch::load_state();
        let (busy, step) = fetch_status(&state);
        let line = if state.current.is_empty() || !state.working() {
            step.to_owned()
        } else {
            format!("{step} {}", state.current)
        };
        if busy && line != said {
            println!("{line}…");
            said = line;
        }
        if finished && !busy {
            break;
        }
        thread::sleep(Duration::from_millis(200));
    }
    let result = work.join().unwrap_or_else(|_| bail!("the check crashed"));

    let findings = Findings::load(&Vault::new());
    let state = autofetch::load_state();
    let now = analysed();
    let (old, new) = demos(&findings, &state, &now)
        .into_iter()
        .partition::<Vec<_>, _>(|demo| {
            before.contains_key(demo["name"].as_str().unwrap_or_default())
        });
    for demo in &new {
        println!("{}", describe(demo));
    }
    println!(
        "Matches with a demo that omarCS already had: {}.",
        old.len()
    );
    if !findings.problem.is_empty() {
        println!("{}", findings.problem);
    }
    result?;
    if !state.error.is_empty() {
        bail!(state.error);
    }
    Ok(0)
}

fn describe(demo: &Value) -> String {
    let text = |name: &str| demo[name].as_str().unwrap_or("unknown");
    let played = demo["playedAt"]
        .as_str()
        .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
        .map_or("unknown date".to_owned(), |time| moment(time.to_utc()));
    format!(
        "{played}  {} {}: {}",
        text("mode"),
        demo["map"].as_str().unwrap_or("match"),
        text("detail")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_code_is_square_and_has_a_light_border() {
        let drawn = half_blocks("https://s.team/q/1/1234567890");
        let lines = drawn
            .lines()
            .map(|line| {
                line.trim_start_matches("\x1b[97;40m")
                    .trim_end_matches("\x1b[0m")
                    .chars()
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        assert!(lines[0].iter().all(|square| *square == '█'));
        assert!(lines.iter().all(|line| line.len() == lines[0].len()));
        assert_eq!(lines.len(), lines[0].len().div_ceil(2));
        assert!(lines.iter().all(|line| line[0] == '█' && line[1] == '█'));
    }
}
