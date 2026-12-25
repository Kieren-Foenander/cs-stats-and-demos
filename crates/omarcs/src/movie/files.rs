//! Where scripts are kept: on the disk, or in the browser in a table that the
//! page stores away.

#[cfg(not(target_family = "wasm"))]
pub use disk::{changed, exists, names, read, write};
#[cfg(target_family = "wasm")]
pub use table::{changed, exists, fill, names, news, read, remove, write};

#[cfg(not(target_family = "wasm"))]
mod disk {
    use std::fs;
    use std::path::Path;
    use std::time::UNIX_EPOCH;

    use anyhow::{Context, Result};

    pub fn read(path: &Path) -> Result<Vec<u8>> {
        fs::read(path).with_context(|| format!("reading {}", path.display()))
    }

    /// Replaces a file in one go, so nobody ever reads half of it.
    pub fn write(path: &Path, bytes: &[u8]) -> Result<()> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        let new = path.with_extension(format!("{}.new", std::process::id()));
        fs::write(&new, bytes).with_context(|| format!("writing {}", new.display()))?;
        fs::rename(&new, path).with_context(|| format!("writing {}", path.display()))
    }

    pub fn exists(path: &Path) -> bool {
        path.exists()
    }

    /// When a file was last written, in seconds since 1970.
    pub fn changed(path: &Path) -> Option<u64> {
        let when = path.metadata().ok()?.modified().ok()?;
        Some(when.duration_since(UNIX_EPOCH).ok()?.as_secs())
    }

    /// The names of what is in a folder.
    pub fn names(folder: &Path) -> Vec<String> {
        let entries = fs::read_dir(folder).into_iter().flatten().flatten();
        entries
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect()
    }
}

#[cfg(target_family = "wasm")]
mod table {
    use std::cell::RefCell;
    use std::collections::{BTreeMap, BTreeSet};
    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    use anyhow::{Context, Result};

    /// Every file by its path: when it was written, and what is in it.
    type Table = BTreeMap<String, (u64, String)>;

    thread_local! {
        static FILES: RefCell<Table> = const { RefCell::new(BTreeMap::new()) };
        static NEWS: RefCell<BTreeSet<String>> = const { RefCell::new(BTreeSet::new()) };
    }

    fn name(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    /// Starts with what the page has kept.
    pub fn fill(files: Table) {
        FILES.set(files);
    }

    /// What was written since this was last asked, for the page to keep, and
    /// nothing for what was removed.
    pub fn news() -> BTreeMap<String, Option<(u64, String)>> {
        let names = NEWS.take();
        FILES.with_borrow(|files| {
            names
                .into_iter()
                .map(|name| {
                    let file = files.get(&name).cloned();
                    (name, file)
                })
                .collect()
        })
    }

    /// Takes a file away, or a folder with everything in it.
    pub fn remove(path: &Path) {
        let whole = name(path);
        let start = format!("{whole}/");
        FILES.with_borrow_mut(|files| {
            NEWS.with_borrow_mut(|news| {
                files.retain(|path, _| {
                    let gone = *path == whole || path.starts_with(&start);
                    if gone {
                        news.insert(path.clone());
                    }
                    !gone
                });
            });
        });
    }

    pub fn read(path: &Path) -> Result<Vec<u8>> {
        let name = name(path);
        FILES.with_borrow(|files| {
            let (_, text) = files.get(&name).with_context(|| format!("no {name}"))?;
            Ok(text.clone().into_bytes())
        })
    }

    pub fn write(path: &Path, bytes: &[u8]) -> Result<()> {
        let name = name(path);
        let text = String::from_utf8(bytes.to_vec())?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        FILES.with_borrow_mut(|files| files.insert(name.clone(), (now, text)));
        NEWS.with_borrow_mut(|news| news.insert(name));
        Ok(())
    }

    pub fn exists(path: &Path) -> bool {
        let name = name(path);
        FILES.with_borrow(|files| {
            files.contains_key(&name)
                || files
                    .range(format!("{name}/")..)
                    .next()
                    .is_some_and(|(other, _)| other.starts_with(&format!("{name}/")))
        })
    }

    pub fn changed(path: &Path) -> Option<u64> {
        FILES.with_borrow(|files| Some(files.get(&name(path))?.0))
    }

    pub fn names(folder: &Path) -> Vec<String> {
        let start = format!("{}/", name(folder));
        FILES.with_borrow(|files| {
            let mut names = files
                .range(start.clone()..)
                .map_while(|(path, _)| path.strip_prefix(&start))
                .filter_map(|rest| rest.split('/').next())
                .map(str::to_owned)
                .collect::<Vec<_>>();
            names.dedup();
            names
        })
    }
}
