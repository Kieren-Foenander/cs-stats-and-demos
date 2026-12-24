//! Finds files the way the game does: in the map first, then in its own
//! archives.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;
use std::rc::Rc;

use anyhow::{Context, Result};

use super::archive::Archive;
use super::material::Material;
use super::resource::Resource;

pub struct Files {
    archives: Vec<Rc<Archive>>,
    materials: RefCell<HashMap<String, Option<Rc<Material>>>>,
}

impl Files {
    /// The archives of the game itself; `game` is the folder that `csgo` is in.
    pub fn open(game: &Path) -> Result<Self> {
        let own = Archive::open(&game.join("csgo/pak01_dir.vpk"))?;
        let core = Archive::open(&game.join("core/pak01_dir.vpk")).ok();
        Ok(Self {
            archives: std::iter::once(own).chain(core).map(Rc::new).collect(),
            materials: RefCell::default(),
        })
    }

    /// The same, but looking in a map before anywhere else.
    pub fn with(&self, map: Archive) -> Self {
        Self {
            archives: std::iter::once(Rc::new(map))
                .chain(self.archives.iter().cloned())
                .collect(),
            materials: RefCell::default(),
        }
    }

    /// A file by the name others know it by, or nothing if the game lacks it.
    pub fn find(&self, name: &str) -> Result<Option<Resource>> {
        if name.is_empty() {
            return Ok(None);
        }
        let path = format!("{}_c", name.replace('\\', "/").to_lowercase());
        for archive in &self.archives {
            if let Some(file) = archive.read(&path)? {
                return Resource::open(file).map(Some).context(path);
            }
        }
        Ok(None)
    }

    pub fn material(&self, name: &str) -> Result<Option<Rc<Material>>> {
        if let Some(known) = self.materials.borrow().get(name) {
            return Ok(known.clone());
        }
        let material = self
            .find(name)?
            .map(|file| Material::read(&file).map(Rc::new).context(name.to_owned()))
            .transpose()?;
        self.materials
            .borrow_mut()
            .insert(name.to_owned(), material.clone());
        Ok(material)
    }
}
