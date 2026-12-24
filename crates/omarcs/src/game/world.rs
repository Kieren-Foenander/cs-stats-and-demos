//! Turns a map of the game into one list of vertices and a description of how
//! the game would draw it. Pictures are not touched.

mod build;
mod entities;
mod light;
mod place;
mod sight;

use std::path::Path;
use std::rc::Rc;

use anyhow::{Context, Result};
use serde::{Serialize, Serializer};

use super::archive::Archive;
use super::files::Files;
use build::{Group, Shapes};
use entities::Entity;
use light::Lighting;
use sight::{Sight, Visibility};

use super::material::Material;

/// What is in the file next to it, in the order the website reads it.
#[derive(Serialize)]
pub struct Description {
    pub vertices: usize,
    #[serde(serialize_with = "each")]
    materials: Vec<Rc<Material>>,
    groups: Vec<Group>,
    lighting: Lighting,
    #[serde(skip_serializing_if = "Option::is_none")]
    backdrop: Option<Backdrop>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sight: Option<Sight>,
}

fn each<S: Serializer>(list: &[Rc<Material>], to: S) -> Result<S::Ok, S::Error> {
    to.collect_seq(list.iter().map(Rc::as_ref))
}

/// The distant scenery: a small map of its own, seen by a camera that moves
/// `scale` times slower than you do.
#[derive(Serialize)]
struct Backdrop {
    map: String,
    origin: [f32; 3],
    scale: f32,
}

/// A map, or the scenery around one.
pub struct World {
    pub description: Description,
    pub lists: Vec<Vec<u8>>,
}

/// `game` is the folder that `csgo` is in. The second world is the scenery.
pub fn read(game: &Path, map: &str) -> Result<(World, Option<World>)> {
    let files = Files::open(game)?;
    let maps = game.join("csgo/maps");
    let own = files.with(Archive::open(&maps.join(format!("{map}.vpk")))?);
    let placed = entities::of_map(&own, map)?;
    let beyond = entities::scenery(&placed)
        .and_then(|name| Some((name, Archive::open(&maps.join(format!("{name}.vpk"))).ok()?)));
    let Some((name, archive)) = beyond else {
        return Ok((build(&own, map, &placed, &[], false)?, None));
    };
    let distant = files.with(archive);
    let around = entities::of_map(&distant, name)?;
    let scenery = build(&distant, name, &around, &[], true)?;
    let mut world = build(&own, map, &placed, &around, false)?;
    let camera = around.iter().find(|entity| entity.is("sky_camera"));
    world.description.backdrop = Some(Backdrop {
        map: name.to_owned(),
        origin: camera
            .and_then(|camera| camera.get("origin").floats())
            .unwrap_or_default(),
        scale: camera
            .and_then(|camera| camera.float("scale"))
            .unwrap_or(1.0),
    });
    Ok((world, Some(scenery)))
}

fn build(
    files: &Files,
    map: &str,
    placed: &[Entity],
    distant: &[Entity],
    scenery: bool,
) -> Result<World> {
    let lighting = light::read(files, placed, distant)?;
    let mut shapes = Shapes::default();
    place::map(files, map, &lighting, &mut shapes)
        .with_context(|| format!("the shapes of {map}"))?;
    let (groups, corners) = shapes.sorted();
    // Scenery is seen from everywhere.
    let visibility = if scenery {
        None
    } else {
        Visibility::read(files, map)?
    };
    let seen = visibility.map(|visibility| {
        let seen = visibility.groups(&groups, &lighting, &shapes.lists.position, &corners);
        (visibility, seen)
    });
    let mut description = Description {
        vertices: shapes.lists.position.len() / 3,
        materials: shapes.materials,
        groups,
        lighting,
        backdrop: None,
        sight: None,
    };
    let mut lists = shapes.lists.into_bytes();
    lists.push(corners.into_iter().flat_map(u32::to_le_bytes).collect());
    if let Some((visibility, seen)) = seen {
        description.sight = Some(visibility.describe());
        lists.extend(visibility.into_lists());
        lists.push(seen);
    }
    Ok(World { description, lists })
}
