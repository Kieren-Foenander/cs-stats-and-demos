//! Reads the local CS2 install: its archives, pictures, models and maps.

mod archive;
mod bytes;
pub mod disk;
mod figure;
mod files;
pub mod install;
mod kv3;
mod lz4;
mod material;
mod meshopt;
mod model;
mod pictures;
mod resource;
mod sound;
mod walls;
pub mod world;

pub use kv3::zstd as unzstd;

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    use rayon::prelude::*;

    use super::kv3::{self, Kv};
    use super::{archive::Archive, resource::Resource};

    /// The game's own folder, for tests that only run where CS2 is.
    fn install(file: &str) -> Archive {
        let game = std::env::var_os("OMARCS_CS2").expect("OMARCS_CS2 is .../game/csgo");
        Archive::open(&PathBuf::from(game).join(file)).expect("an archive")
    }

    #[test]
    #[ignore = "needs CS2"]
    fn reads_every_value_of_a_map() {
        for (file, each) in [("maps/de_cache.vpk", 1), ("pak01_dir.vpk", 23)] {
            let archive = install(file);
            let mut names = archive
                .names()
                .filter(|name| {
                    [
                        "vwrld_c",
                        "vwnod_c",
                        "vmdl_c",
                        "vmesh_c",
                        "vmat_c",
                        "vents_c",
                        "vvis_c",
                        "vphys_c",
                        "vnmclip_c",
                        "vnmskel_c",
                    ]
                    .iter()
                    .any(|kind| name.ends_with(kind))
                })
                .collect::<Vec<_>>();
            names.sort_unstable();
            let problems = names
                .par_iter()
                .step_by(each)
                .filter_map(|name| {
                    let read = || {
                        let file = archive.read(name)?.expect("a listed file");
                        let file = Resource::open(file)?;
                        for block in [b"DATA", b"CTRL", b"PHYS", b"INSG"] {
                            if file.named(block).is_some_and(|block| !block.is_empty()) {
                                file.values(block)?;
                            }
                        }
                        anyhow::Ok(())
                    };
                    let kind = name.rsplit('.').next().unwrap_or_default();
                    read()
                        .err()
                        .map(|error| (kind, format!("{name}: {error:#}")))
                })
                .collect::<Vec<_>>();
            let mut kinds = BTreeMap::<_, Vec<_>>::new();
            for (kind, problem) in problems {
                kinds.entry(kind).or_default().push(problem);
            }
            println!("{file}: {} files", names.len() / each);
            for (kind, problems) in &kinds {
                println!("{kind}: {} bad, such as {}", problems.len(), problems[0]);
            }
            assert!(kinds.is_empty());
        }
    }

    fn show(value: &Kv, depth: usize) {
        let pad = "  ".repeat(depth);
        match value {
            Kv::Table(entries) => {
                for (key, value) in entries {
                    match value {
                        Kv::Table(_) => {
                            println!("{pad}{key}:");
                            show(value, depth + 1);
                        }
                        Kv::List(items)
                            if !matches!(items.first(), Some(Kv::Table(_) | Kv::List(_))) =>
                        {
                            println!(
                                "{pad}{key}: {} {:?}",
                                items.len(),
                                &items[..items.len().min(5)]
                            );
                        }
                        Kv::List(items) => {
                            println!("{pad}{key}: list of {}", items.len());
                            for item in items.iter().take(2) {
                                show(item, depth + 1);
                                println!("{pad}  -");
                            }
                        }
                        Kv::Blob(bytes) => println!("{pad}{key}: {} bytes", bytes.len()),
                        _ => println!("{pad}{key}: {value:?}"),
                    }
                }
            }
            Kv::List(items) => {
                for item in items.iter().take(5) {
                    show(item, depth + 1);
                }
            }
            _ => println!("{pad}{value:?}"),
        }
    }

    /// Writes the maps of `OMARCS_MAPS` to `OMARCS_OUT`, to compare with others.
    #[test]
    #[ignore = "needs CS2, and maps to read"]
    fn writes_maps() {
        let game = PathBuf::from(std::env::var_os("OMARCS_CS2").expect("OMARCS_CS2"));
        let game = game.parent().expect("the folder above csgo");
        let install = super::install::Install::new(game.to_owned());
        let out = PathBuf::from(std::env::var_os("OMARCS_OUT").expect("OMARCS_OUT"));
        for map in std::env::var("OMARCS_MAPS")
            .expect("OMARCS_MAPS")
            .split(',')
        {
            let started = std::time::Instant::now();
            let (world, scenery) = install.world(map).expect("a map");
            println!(
                "{map}: {:?}, {} vertices",
                started.elapsed(),
                world.description.vertices
            );
            let worlds = [(String::new(), Some(world)), ("-sky".to_owned(), scenery)];
            for (end, world) in worlds {
                let Some(world) = world else { continue };
                let name = out.join(format!("{map}{end}"));
                let text = serde_json::to_vec(&world.description).expect("json");
                std::fs::write(name.with_extension("json"), text).expect("written");
                std::fs::write(name.with_extension("bin"), world.lists.concat()).expect("written");
            }
        }
    }

    /// Prints what is in the file of `OMARCS_SHOW`, written as archive:file.
    #[test]
    #[ignore = "needs CS2, and a file to show"]
    fn shows_a_file() {
        let wanted = std::env::var("OMARCS_SHOW").expect("OMARCS_SHOW is archive:file");
        let (file, name) = wanted.split_once(':').expect("archive:file");
        let archive = install(file);
        let Some(bytes) = archive.read(name).expect("readable") else {
            let mut names = archive
                .names()
                .filter(|other| other.contains(name))
                .collect::<Vec<_>>();
            names.sort_unstable();
            return println!("{}", names[..names.len().min(400)].join("\n"));
        };
        let file = Resource::open(bytes).expect("a resource");
        for (index, (name, length)) in file.names().enumerate() {
            println!("== {index} {name} {length}");
            if let Ok(value) = kv3::read(file.block(index).expect("a block")) {
                show(&value, 1);
            }
        }
    }
}
