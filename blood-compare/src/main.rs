//! Proves that the Blood parser finds the same facts as the Rust one.
//!
//!     facts-compare dump DEMO OUT      the Rust parser's facts, as a file of columns
//!     facts-compare check RUST BLOOD   compares two such files, value by value
//!     facts-compare load BLOOD         makes Rust's facts of such a file, and checks
//!                                      that they are the same
//!
//! The Rust modules of omarCS are used as they are, through links in this folder.

#![allow(dead_code)]

mod ballistics;
mod columns;
mod duels;
mod dump;
mod geometry;
mod hitbox;
mod load;
mod match_facts;
mod parser_adapter;
mod replay;
mod ticks;

/// Map geometry looks here for a tool that this program never needs.
mod autofetch {
    pub fn vrf_root() -> std::path::PathBuf {
        std::path::PathBuf::from("/nonexistent")
    }
}

use std::collections::BTreeSet;
use std::path::Path;
use std::process::ExitCode;

use anyhow::{Context, Result, bail};

use columns::{Column, Columns, width};
use match_facts::MatchFacts;

fn main() -> Result<ExitCode> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    match args[..] {
        ["dump", demo, out] => {
            let parsed = parser_adapter::parse(Path::new(demo))?;
            let facts = MatchFacts::from_output(parsed.output);
            std::fs::write(out, dump::columns(&facts).write())
                .with_context(|| format!("writing {out}"))?;
            Ok(ExitCode::SUCCESS)
        }
        ["check", rust, blood] => {
            let [rust, blood] = [rust, blood].map(read);
            let (rust, blood) = (rust?, blood?);
            Ok(if check(&Columns::read(&rust)?, &Columns::read(&blood)?) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            })
        }
        ["load", blood] => {
            let file = read(blood)?;
            let started = std::time::Instant::now();
            let columns = Columns::read(&file)?;
            let facts = load::facts(&columns)?;
            println!(
                "loaded in {:.1} ms",
                started.elapsed().as_secs_f64() * 1000.0
            );
            Ok(if check(&dump::columns(&facts), &columns) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            })
        }
        _ => bail!("usage: facts-compare dump DEMO OUT | check RUST BLOOD | load BLOOD"),
    }
}

fn read(file: &str) -> Result<Vec<u8>> {
    std::fs::read(file).with_context(|| format!("reading {file}"))
}

/// Prints every column that differs and a line with the totals.
fn check(rust: &Columns<'_>, blood: &Columns<'_>) -> bool {
    let names = rust
        .by_name
        .keys()
        .chain(blood.by_name.keys())
        .collect::<BTreeSet<_>>();
    let (mut values, mut bytes, mut wrong) = (0, 0, 0);
    for name in &names {
        let (Some(a), Some(b)) = (rust.by_name.get(*name), blood.by_name.get(*name)) else {
            println!(
                "{name}: only in {}",
                if rust.by_name.contains_key(*name) {
                    "Rust"
                } else {
                    "Blood"
                }
            );
            wrong += 1;
            continue;
        };
        values += a.count;
        bytes += a.bytes.len();
        wrong += usize::from(!same(name, a, b));
    }
    println!(
        "{}: {} columns, {values} values, {bytes} bytes, {wrong} columns differ",
        if wrong == 0 { "same" } else { "DIFFERENT" },
        names.len(),
    );
    wrong == 0
}

fn same(name: &str, a: &Column<'_>, b: &Column<'_>) -> bool {
    if a.kind == b.kind && a.count == b.count && a.bytes == b.bytes {
        return true;
    }
    if a.kind != b.kind {
        println!(
            "{name}: type {} in Rust, {} in Blood",
            a.kind as char, b.kind as char
        );
        return false;
    }
    let (left, right) = (a.values(), b.values());
    let pairs = left
        .iter()
        .zip(&right)
        .enumerate()
        .filter(|(_, (x, y))| x != y);
    let differ = pairs.clone().count();
    if differ == 0 && a.count == b.count {
        return width(a.kind).is_none();
    }
    println!(
        "{name}: {} values in Rust, {} in Blood, {differ} of the shared ones differ",
        a.count, b.count
    );
    for (index, (x, y)) in pairs.take(4) {
        println!("    [{index}] Rust {}, Blood {}", a.show(x), b.show(y));
    }
    false
}
