//! A stored match with its Demo parsed again.

use std::path::Path;

use anyhow::{Result, anyhow};
use serde_json::Value;

use crate::geometry::{self, Mesh};
use crate::match_facts::{MatchFacts, PlayerId};
use crate::storage::Store;
use crate::{metrics, parser_adapter};

pub struct LoadedMatch {
    pub facts: MatchFacts,
    /// Whose Match Report it is.
    pub player: PlayerId,
    pub mesh: Option<Mesh>,
}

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

pub fn report(id: &str) -> Result<Value> {
    Store::open(None)?
        .matches(1000)?
        .into_iter()
        .find(|report| report["id"] == id)
        .ok_or_else(|| anyhow!("no match {id}"))
}
