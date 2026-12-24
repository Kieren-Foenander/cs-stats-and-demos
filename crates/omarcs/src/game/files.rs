//! Finds files the way the game does: in the map first, then in its own
//! archives.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use anyhow::{Context, Result};

use super::archive::Archive;
use super::material::Material;
use super::resource::Resource;

pub struct Files {
    archives: Vec<Arc<Archive>>,
    materials: RefCell<HashMap<String, Option<Rc<Material>>>>,
}

impl Files {
    /// Looks through `archives` in this order.
    pub fn new(archives: Vec<Arc<Archive>>) -> Self {
        Self {
            archives,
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
