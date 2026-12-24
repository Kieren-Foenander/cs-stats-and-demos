//! A match with its Demo parsed.

use crate::geometry::Mesh;
use crate::match_facts::{MatchFacts, PlayerId};

pub struct LoadedMatch {
    pub facts: MatchFacts,
    /// Whose Match Report it is.
    pub player: PlayerId,
    pub mesh: Option<Mesh>,
}

#[cfg(not(target_family = "wasm"))]
pub use stored::{can_open, report, reports};

#[cfg(target_family = "wasm")]
pub use visiting::{can_open, know, report, reports};

/// The matches in somebody's browser. The page says which there are, and keeps
/// the facts of their Demos in files that can be read at any time.
#[cfg(target_family = "wasm")]
mod visiting {
    use std::cell::RefCell;
    use std::path::Path;

    use anyhow::{Context, Result};
    use serde_json::Value;

    use super::LoadedMatch;
    use crate::columns::Columns;
    use crate::game::disk;
    use crate::{browser, load, metrics};

    thread_local! {
        static REPORTS: RefCell<Vec<Value>> = const { RefCell::new(Vec::new()) };
    }

    /// Headlines, newest first. Each has `facts` as well: how many bytes the
    /// file of its facts has, or nothing if there is none.
    pub fn know(reports: Vec<Value>) {
        REPORTS.set(reports);
    }

    pub fn reports() -> Result<Vec<Value>> {
        Ok(REPORTS.with_borrow(Clone::clone))
    }

    pub fn can_open(report: &Value) -> bool {
        report["facts"].is_u64()
    }

    pub fn report(id: &str) -> Result<Value> {
        REPORTS.with_borrow(|reports| {
            reports
                .iter()
                .find(|report| report["id"] == id)
                .cloned()
                .with_context(|| format!("no match {id}"))
        })
    }

    impl LoadedMatch {
        pub fn open(id: &str) -> Result<Self> {
            let report = report(id)?;
            let length = report["facts"]
                .as_u64()
                .context("the Demo for this match is no longer in the browser")?;
            let mut file = vec![0; length as usize];
            disk::read_at(Path::new(&format!("facts/{id}")), 0, &mut file)?;
            let facts = load::facts(&Columns::read(&file)?)?;
            drop(file);
            let selector = report["player"]["steamId"].as_str().unwrap_or_default();
            let player = metrics::resolve_player(&facts, selector)?;
            let mesh = browser::walls(&facts.map).ok();
            Ok(Self {
                facts,
                player,
                mesh,
            })
        }
    }
}

#[cfg(not(target_family = "wasm"))]
mod stored {
    use std::path::Path;

    use anyhow::{Result, anyhow};
    use serde_json::Value;

    use super::LoadedMatch;
    use crate::match_facts::MatchFacts;
    use crate::storage::Store;
    use crate::{geometry, metrics, parser_adapter};

    impl LoadedMatch {
        pub fn open(id: &str) -> Result<Self> {
            let report = report(id)?;
            let demo = Path::new(report["path"].as_str().unwrap_or_default());
            if !demo.is_file() {
                return Err(anyhow!("the Demo for this match is no longer on disk"));
            }
            let parsed = parser_adapter::parse(demo)?;
            let facts = MatchFacts::from_output(parsed.output);
            let selector = report["player"]["steamId"].as_str().unwrap_or_default();
            let player = metrics::resolve_player(&facts, selector)?;
            let mesh = geometry::load_map_mesh(&facts.map);
            Ok(Self {
                facts,
                player,
                mesh,
            })
        }
    }

    /// Every Match Report, newest first.
    pub fn reports() -> Result<Vec<Value>> {
        Store::open(None)?.matches(1000)
    }

    /// Whether the Demo of a match is still there.
    pub fn can_open(report: &Value) -> bool {
        let path = report["path"].as_str();
        path.is_some_and(|path| Path::new(path).is_file())
    }

    pub fn report(id: &str) -> Result<Value> {
        reports()?
            .into_iter()
            .find(|report| report["id"] == id)
            .ok_or_else(|| anyhow!("no match {id}"))
    }
}
