//! Proves that the Blood parser finds the same facts as the Rust one.
//!
//!     facts-compare dump DEMO OUT      the Rust parser's facts, as a file of columns
//!     facts-compare check RUST BLOOD   compares two such files, value by value
//!
//! The Rust modules of omarCS are used as they are, through links in this folder.

#![allow(dead_code)]

mod ballistics;
mod columns;
mod dump;
mod duels;
mod geometry;
mod hitbox;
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
            std::fs::write(out, dump::columns(&facts).write()).with_context(|| format!("writing {out}"))?;
            Ok(ExitCode::SUCCESS)
        }
        ["check", rust, blood] => {
            let rust = Columns::read(&std::fs::read(rust).with_context(|| format!("reading {rust}"))?)?;
            let blood = Columns::read(&std::fs::read(blood).with_context(|| format!("reading {blood}"))?)?;
            Ok(if check(&rust, &blood) { ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        _ => bail!("usage: facts-compare dump DEMO OUT | facts-compare check RUST BLOOD"),
    }
}

/// Prints every column that differs and a line with the totals.
fn check(rust: &Columns, blood: &Columns) -> bool {
    let names = rust.by_name.keys().chain(blood.by_name.keys()).collect::<BTreeSet<_>>();
    let (mut values, mut bytes, mut wrong) = (0, 0, 0);
    for name in &names {
        let (Some(a), Some(b)) = (rust.by_name.get(*name), blood.by_name.get(*name)) else {
            println!("{name}: only in {}", if rust.by_name.contains_key(*name) { "Rust" } else { "Blood" });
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

fn same(name: &str, a: &Column, b: &Column) -> bool {
    if a.kind == b.kind && a.count == b.count && a.bytes == b.bytes {
        return true;
    }
    if a.kind != b.kind {
        println!("{name}: type {} in Rust, {} in Blood", a.kind as char, b.kind as char);
        return false;
    }
    let (left, right) = (a.values(), b.values());
    let pairs = left.iter().zip(&right).enumerate().filter(|(_, (x, y))| x != y);
    let differ = pairs.clone().count();
    if differ == 0 && a.count == b.count {
        return width(a.kind).is_none();
    }
    println!("{name}: {} values in Rust, {} in Blood, {differ} of the shared ones differ", a.count, b.count);
    for (index, (x, y)) in pairs.take(4) {
        println!("    [{index}] Rust {}, Blood {}", a.show(x), b.show(y));
    }
    false
}
