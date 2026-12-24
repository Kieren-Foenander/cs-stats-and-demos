//! Match Reports of Demos in a folder.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use anyhow::{Context, Result};
use chrono::{DateTime, SecondsFormat, Utc};
use sha2::{Digest, Sha256};

use super::{MatchReport, ReportMeta, assemble};
use crate::match_facts::MatchFacts;
use crate::{geometry, metrics, parser_adapter};

pub fn generate(demo: &Path, player_selector: &str) -> Result<MatchReport> {
    let checksum = checksum_path(demo)?;
    let played_at = played_at(demo)?;
    let path = demo
        .canonicalize()
        .unwrap_or_else(|_| demo.to_path_buf())
        .to_string_lossy()
        .into_owned();
    let parsed = parser_adapter::parse(demo)?;
    let facts = MatchFacts::from_output(parsed.output);
    let player = metrics::resolve_player(&facts, player_selector)?;
    let mesh = geometry::load_map_mesh(&facts.map);
    Ok(assemble(
        &facts,
        player,
        ReportMeta {
            path,
            checksum,
            played_at,
        },
        mesh.as_ref(),
    ))
}

pub fn checksum_path(path: &Path) -> Result<String> {
    let mut file = File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .with_context(|| format!("reading {}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn played_at(path: &Path) -> Result<String> {
    let modified = path
        .metadata()
        .with_context(|| format!("statting {}", path.display()))?
        .modified()
        .with_context(|| format!("mtime for {}", path.display()))?;
    Ok(DateTime::<Utc>::from(modified).to_rfc3339_opts(SecondsFormat::Secs, false))
}
