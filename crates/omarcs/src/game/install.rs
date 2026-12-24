//! What the website shows straight out of a CS2 install: maps, textures,
//! radars and pictures.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

use super::archive::Archive;
use super::files::Files;
use super::world::{self, World};
use super::{disk, figure, pictures, sound, walls};
use crate::geometry::Mesh;

pub struct Install {
    /// The folder that `csgo` and `core` are in.
    game: PathBuf,
    archives: Mutex<HashMap<PathBuf, Opened>>,
}

struct Opened {
    changed: Option<SystemTime>,
    archive: Arc<Archive>,
}

/// A picture, and what kind it is to a browser.
pub struct Picture {
    pub kind: &'static str,
    pub bytes: Vec<u8>,
}

impl Install {
    pub fn new(game: PathBuf) -> Self {
        Self {
            game,
            archives: Mutex::default(),
        }
    }

    /// Opened again when a game update replaces it.
    fn archive(&self, path: &Path) -> Result<Arc<Archive>> {
        let changed = disk::changed(path)?;
        let mut archives = self
            .archives
            .lock()
            .unwrap_or_else(|lock| lock.into_inner());
        if let Some(opened) = archives.get(path)
            && opened.changed == changed
        {
            return Ok(Arc::clone(&opened.archive));
        }
        let archive = Arc::new(Archive::open(path)?);
        let opened = Opened {
            changed,
            archive: Arc::clone(&archive),
        };
        archives.insert(path.to_owned(), opened);
        Ok(archive)
    }

    fn own(&self) -> Result<Arc<Archive>> {
        self.archive(&self.game.join("csgo/pak01_dir.vpk"))
    }

    /// The archives of a map in the order the game looks through them.
    fn archives(&self, map: &str) -> Result<Vec<Arc<Archive>>> {
        let map = self.game.join(format!("csgo/maps/{map}.vpk"));
        let mut found = vec![self.archive(&map)?, self.own()?];
        found.extend(self.archive(&self.game.join("core/pak01_dir.vpk")).ok());
        Ok(found)
    }

    /// Everything to look through for a map, or nothing if there is no such map.
    pub(super) fn files(&self, map: &str) -> Option<Files> {
        Some(Files::new(self.archives(map).ok()?))
    }

    /// A map and the scenery around it, ready to be drawn.
    pub fn world(&self, map: &str) -> Result<(World, Option<World>)> {
        ensure!(map_name(map), "{map} is not a map name");
        world::read(self, map)
    }

    /// What stops bullets and eyes on a map.
    pub fn walls(&self, map: &str) -> Result<Mesh> {
        ensure!(map_name(map), "{map} is not a map name");
        walls::read(&Files::new(self.archives(map)?), map)
    }

    /// A texture as the game stores it, no wider or taller than `largest`.
    pub fn texture(&self, map: &str, largest: &str, name: &str) -> Result<Picture> {
        let map = map_path(map).with_context(|| format!("{map} is not a map name"))?;
        let largest = largest.parse().context("texture size is not a number")?;
        let name = name
            .strip_suffix(".vtex")
            .context("only textures can be read")?;
        for archive in self.archives(&map)? {
            if let Some(file) = archive.read(&format!("{name}.vtex_c"))? {
                return Ok(Picture {
                    kind: "application/octet-stream",
                    bytes: pictures::texture(&file, largest)?,
                });
            }
        }
        bail!("CS2 has no texture {name}")
    }

    /// A player, a gun or their movements as glTF, by the name the website
    /// has for it.
    pub fn figure(&self, name: &str) -> Result<Vec<u8>> {
        let own = self.own()?;
        let mut archives = vec![Arc::clone(&own)];
        archives.extend(self.archive(&self.game.join("core/pak01_dir.vpk")).ok());
        figure::read(&own, &Files::new(archives), name).with_context(|| name.to_owned())
    }

    /// A sound by its place in the game's folder of sounds.
    pub fn sound(&self, name: &str) -> Result<Vec<u8>> {
        let file = self.own()?.read(&format!("sounds/{name}.vsnd_c"))?;
        let file = file.with_context(|| format!("CS2 has no sound {name}"))?;
        sound::read(file).with_context(|| name.to_owned())
    }

    /// The names of the game's own files that start with `folder`.
    pub fn names(&self, folder: &str) -> Result<Vec<String>> {
        let own = self.own()?;
        let names = own.names().filter(|name| name.starts_with(folder));
        Ok(names.map(str::to_owned).collect())
    }

    /// Where a map's radar pictures belong in the world, highest floor first.
    pub fn radar(&self, map: &str) -> Result<Value> {
        ensure!(map_name(map), "{map} is not a map name");
        let text = self
            .own()?
            .read(&format!("resource/overviews/{map}.txt"))?
            .with_context(|| format!("CS2 has no radar for {map}"))?;
        pictures::overview(map, &String::from_utf8_lossy(&text))
    }

    /// One of the game's own pictures of a weapon or a kill.
    pub fn icon(&self, folder: &str, name: &str) -> Result<Picture> {
        let folder = match folder {
            "equipment" => "icons/equipment",
            "ui" => "icons/ui",
            "kill" => "hud/deathnotice",
            "map" => "map_icons",
            "rank" => "icons/skillgroups",
            _ => bail!("no icons in {folder}"),
        };
        let own = self.own()?;
        let file = name
            .strip_suffix(".svg")
            .map(|name| own.read(&format!("panorama/images/{folder}/{name}.vsvg_c")))
            .transpose()?
            .flatten()
            .with_context(|| format!("CS2 has no icon {name}"))?;
        Ok(Picture {
            kind: "image/svg+xml",
            bytes: pictures::drawing(&file)?.to_vec(),
        })
    }

    /// A map's loading screen, 360, 720 or 1080 pixels high. View 0 is the
    /// one from the main menu; the others only come in the larger sizes. A few
    /// are missing or packed in a way browsers cannot read: those are shown
    /// smaller, or else as the first one.
    pub fn art(&self, map: &str, height: &str, view: &str) -> Result<Picture> {
        ensure!(map_name(map), "{map} is not a map name");
        if !["360p", "720p", "1080p"].contains(&height) {
            bail!("no pictures of size {height}");
        }
        let view = view.parse::<u8>().context("view is not a number")?;
        let named = |height: &str, name: &str| {
            format!("panorama/images/map_icons/screenshots/{height}/{name}_png.vtex_c")
        };
        let other = format!("{map}_{view}");
        let mut choices = vec![named(height, map)];
        if view > 0 {
            choices.splice(0..0, [named(height, &other), named("720p", &other)]);
        }
        let own = self.own()?;
        for choice in choices {
            let Some(file) = own.read(&choice)? else {
                continue;
            };
            if let Ok(photo) = pictures::photo(&file) {
                return Ok(Picture {
                    kind: "image/png",
                    bytes: photo.to_vec(),
                });
            }
        }
        bail!("CS2 has no picture of {map}")
    }
}

pub fn map_name(map: &str) -> bool {
    map.split_once('_').is_some_and(|(kind, rest)| {
        ["de", "cs", "ar"].contains(&kind)
            && !rest.is_empty()
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
    })
}

/// Where the game keeps a map. Distant scenery is a map of its own further
/// down, with `~` between its folders.
fn map_path(map: &str) -> Option<String> {
    let scenery = map.starts_with("prefabs~")
        && map.split('~').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        });
    (map_name(map) || scenery).then(|| map.replace('~', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distant_scenery_stays_inside_the_maps_folder() {
        assert_eq!(map_path("de_nuke").as_deref(), Some("de_nuke"));
        assert_eq!(
            map_path("prefabs~de_nuke~de_nuke_skybox02").as_deref(),
            Some("prefabs/de_nuke/de_nuke_skybox02")
        );
        for bad in ["prefabs~..~x", "prefabs~~x", "prefabs~a/b", "other~de_nuke"] {
            assert_eq!(map_path(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_map_names_can_be_exported() {
        assert!(map_name("de_dust2"));
        assert!(map_name("cs_office"));
        for bad in ["dust2", "de_", "de_../x", "--help", "de_a b", "xx_map"] {
            assert!(!map_name(bad), "{bad}");
        }
    }
}
