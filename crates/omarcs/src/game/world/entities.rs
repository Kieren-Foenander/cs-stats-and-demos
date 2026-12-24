//! What the level designers placed: lights, fog, sky, doors and so on.

use anyhow::Result;

use super::super::files::Files;
use super::super::kv3::Kv;

pub struct Entity(Kv);

impl Entity {
    pub fn get(&self, name: &str) -> &Kv {
        self.0.get(name)
    }

    pub fn float(&self, name: &str) -> Option<f32> {
        self.get(name).float().map(|value| value as f32)
    }

    pub fn text(&self, name: &str) -> &str {
        self.get(name).text()
    }

    pub fn is(&self, kind: &str) -> bool {
        self.text("classname") == kind
    }

    /// A colour from 0 to 1.
    pub fn color(&self, name: &str) -> Option<[f32; 3]> {
        Some(self.get(name).floats::<3>()?.map(|value| value / 255.0))
    }
}

pub struct List {
    pub name: String,
    pub entities: Vec<Entity>,
    /// The files of the lists below it.
    pub below: Vec<String>,
}

pub fn list(files: &Files, name: &str) -> Result<Option<List>> {
    let Some(file) = files.find(name)? else {
        return Ok(None);
    };
    let data = file.values(b"DATA")?;
    let entities = data.get("m_entityKeyValues").list().iter();
    let entities = entities.map(|entity| {
        let values = entity.get("keyValues3Data").get("values");
        Entity(values.clone())
    });
    let below = data.get("m_childLumps").list().iter();
    Ok(Some(List {
        name: data.get("m_name").text().to_owned(),
        entities: entities.collect(),
        below: below.map(|name| name.text().to_owned()).collect(),
    }))
}

pub fn of_map(files: &Files, map: &str) -> Result<Vec<Entity>> {
    let list = list(files, &format!("maps/{map}/entities/default_ents.vents"))?;
    Ok(list.map(|list| list.entities).unwrap_or_default())
}

/// The map that is the distant scenery of another.
pub fn scenery(entities: &[Entity]) -> Option<&str> {
    let mut names = entities
        .iter()
        .filter(|entity| entity.is("skybox_reference"))
        .map(|entity| entity.text("targetMapName"));
    let name = names.find(|name| !name.is_empty())?;
    let name = name.strip_prefix("maps/").unwrap_or(name);
    Some(name.strip_suffix(".vmap").unwrap_or(name))
}
