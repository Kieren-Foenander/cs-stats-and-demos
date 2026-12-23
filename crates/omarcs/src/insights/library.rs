//! Keeps the insights of every stored match: made once per Demo in the
//! background, one Demo at a time, and read from disk after that.

use std::collections::BTreeMap;
use std::fs;
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serde::Serialize;
use serde_json::Value;

use super::{INSIGHTS_VERSION, MatchInsights};
use crate::match_facts::MatchFacts;
use crate::storage::Store;
use crate::{config, geometry, metrics, parser_adapter};

/// How often to look for matches that were added since.
const LOOK_AGAIN: Duration = Duration::from_secs(20);

#[derive(Default)]
struct Shelf {
    ready: BTreeMap<String, Arc<MatchInsights>>,
    /// Matches that cannot be looked at, and why.
    missing: BTreeMap<String, &'static str>,
    /// Match ids, first played first.
    order: Vec<String>,
    looked: bool,
}

pub struct Library {
    root: PathBuf,
    shelf: Mutex<Shelf>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    pub total: usize,
    pub ready: usize,
    pub missing: BTreeMap<String, &'static str>,
    pub working: bool,
}

/// A parsed Demo is a few hundred MB, which the allocator would otherwise
/// keep for the next one long after the last.
fn release_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        unsafe extern "C" {
            fn malloc_trim(keep: usize) -> std::ffi::c_int;
        }
        // SAFETY: only gives unused pages back, and may be called at any time.
        unsafe { malloc_trim(0) };
    }
}

impl Library {
    /// Starts reading and making insights without holding anyone up.
    pub fn open() -> Arc<Self> {
        let library = Arc::new(Self {
            root: config::data_home().join("omarcs/insights"),
            shelf: Mutex::default(),
        });
        let worker = Arc::clone(&library);
        thread::spawn(move || {
            loop {
                if let Err(problem) = worker.catch_up() {
                    eprintln!("Could not look through the matches: {problem:#}");
                }
                thread::sleep(LOOK_AGAIN);
            }
        });
        library
    }

    pub fn all(&self) -> BTreeMap<String, Arc<MatchInsights>> {
        self.shelf().ready.clone()
    }

    pub fn order(&self) -> Vec<String> {
        self.shelf().order.clone()
    }

    pub fn progress(&self) -> Progress {
        let shelf = self.shelf();
        Progress {
            total: shelf.order.len(),
            ready: shelf.ready.len(),
            missing: shelf.missing.clone(),
            working: !shelf.looked || shelf.ready.len() + shelf.missing.len() < shelf.order.len(),
        }
    }

    fn shelf(&self) -> MutexGuard<'_, Shelf> {
        self.shelf.lock().unwrap_or_else(|lock| lock.into_inner())
    }

    fn catch_up(&self) -> Result<()> {
        let reports = Store::open(None)?.matches(1000)?;
        let waiting = {
            let mut shelf = self.shelf();
            shelf.order = in_order(&reports);
            shelf.looked = true;
            reports
                .iter()
                .filter_map(|report| Some((report["id"].as_str()?, report)))
                .filter(|(id, _)| {
                    !shelf.ready.contains_key(*id) && !shelf.missing.contains_key(*id)
                })
                .collect::<Vec<_>>()
        };
        // What is already on disk first, so pages fill up at once.
        let mut unmade = Vec::new();
        for (id, report) in waiting {
            match self.read(id) {
                Some(insights) => {
                    self.shelf().ready.insert(id.to_owned(), Arc::new(insights));
                }
                None => unmade.push((id, report)),
            }
        }
        for (id, report) in unmade {
            release_memory();
            match self.make(id, report) {
                Ok(insights) => {
                    self.shelf().ready.insert(id.to_owned(), Arc::new(insights));
                }
                Err((why, problem)) => {
                    if let Some(problem) = problem {
                        eprintln!("Could not analyse match {id}: {problem:#}");
                    }
                    self.shelf().missing.insert(id.to_owned(), why);
                }
            }
        }
        release_memory();
        Ok(())
    }

    fn file(&self, id: &str) -> PathBuf {
        self.root.join(format!("{id}.json"))
    }

    /// Stored insights of this version; older ones have to be made again.
    fn read(&self, id: &str) -> Option<MatchInsights> {
        let text = fs::read(self.file(id)).ok()?;
        serde_json::from_slice::<MatchInsights>(&text)
            .ok()
            .filter(|insights| insights.version == INSIGHTS_VERSION)
    }

    fn make(
        &self,
        id: &str,
        report: &Value,
    ) -> std::result::Result<MatchInsights, (&'static str, Option<anyhow::Error>)> {
        let demo = Path::new(report["path"].as_str().unwrap_or_default());
        if !demo.is_file() {
            return Err(("gone", None));
        }
        let made = || -> Result<MatchInsights> {
            let facts = MatchFacts::from_output(parser_adapter::parse(demo)?.output);
            let player = report["player"]["steamId"].as_str().unwrap_or_default();
            let player = metrics::resolve_player(&facts, player)?;
            let mesh = geometry::load_map_mesh(&facts.map);
            let insights = super::calculate(&facts, player, mesh.as_ref());
            self.write(id, &insights)?;
            Ok(insights)
        };
        // The parser may give up loudly on a Demo from another game version.
        // That must not end the work on the others.
        panic::catch_unwind(AssertUnwindSafe(made))
            .unwrap_or_else(|_| Err(anyhow!("the parser stopped")))
            .map_err(|problem| ("unreadable", Some(problem)))
    }

    fn write(&self, id: &str, insights: &MatchInsights) -> Result<()> {
        fs::create_dir_all(&self.root)
            .with_context(|| format!("creating {}", self.root.display()))?;
        let temporary = self.root.join(format!("{id}.{}.part", std::process::id()));
        fs::write(&temporary, serde_json::to_vec(insights)?)?;
        fs::rename(&temporary, self.file(id))?;
        Ok(())
    }
}

/// A report's date is when its Demo was saved, and several are often fetched
/// at once. Valve's match numbers, which start the file names, only go up, so
/// they decide between matches of one day.
fn in_order(reports: &[Value]) -> Vec<String> {
    let mut keys = reports
        .iter()
        .filter_map(|report| {
            let saved = report["playedAt"].as_str().unwrap_or_default();
            let number = Path::new(report["path"].as_str().unwrap_or_default())
                .file_stem()
                .and_then(|name| name.to_str())
                .and_then(|name| name.split('_').next()?.parse::<u64>().ok());
            let day = saved.get(..10).unwrap_or_default();
            Some((day, number, saved, report["id"].as_str()?))
        })
        .collect::<Vec<_>>();
    keys.sort();
    keys.into_iter().map(|(.., id)| id.to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_fetched_together_are_put_in_the_order_they_were_played() {
        let report = |id: &str, saved: &str, name: &str| json!({ "id": id, "playedAt": saved, "path": format!("/demos/{name}.dem") });
        let reports = [
            report("c", "2026-10-02T09:00:00Z", "own-recording"),
            report(
                "b",
                "2026-10-01T10:27:01Z",
                "003845260335795667123_1362747064",
            ),
            report(
                "a",
                "2026-10-01T10:27:09Z",
                "003843971585761345624_1403913066",
            ),
        ];
        assert_eq!(in_order(&reports), ["a", "b", "c"]);
    }
}
