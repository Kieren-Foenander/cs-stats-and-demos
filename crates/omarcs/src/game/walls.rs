//! What stops bullets, sound and eyes on a map: the shapes the game itself
//! uses for that, which are simpler than what is seen.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use std::collections::{BTreeMap, HashMap};

use anyhow::{Context, Result, ensure};

use super::files::Files;
use super::kv3::Kv;
use crate::geometry::{self, Mesh};

type Corner = [f32; 3];

/// Shapes of one kind and material, by their place in the file.
type Runs<'a> = BTreeMap<(usize, usize), Vec<(&'a Kv, bool)>>;

pub fn read(files: &Files, map: &str) -> Result<Mesh> {
    let file = files.find(&format!("maps/{map}/world_physics.vmdl"))?;
    let file = file.with_context(|| format!("CS2 has no walls for {map}"))?;
    let data = file.values(b"PHYS")?;
    let surfaces = surfaces(files, &data)?;
    let kinds = data.get("m_collisionAttributes").list();
    // Maps have no bones, so nothing has to be put in its place.
    let mut runs = Runs::new();
    for part in data.get("m_parts").list() {
        let shape = part.get("m_rnShape");
        for (list, name, hull) in [("m_hulls", "m_Hull", true), ("m_meshes", "m_Mesh", false)] {
            for shape in shape.get(list).list() {
                let place = |name| shape.get(name).index().context("a shape of nothing");
                let run = (
                    place("m_nCollisionAttributeIndex")?,
                    place("m_nSurfacePropertyIndex")?,
                );
                runs.entry(run).or_default().push((shape.get(name), hull));
            }
        }
    }
    let mut triangles = Vec::new();
    let mut starts = Vec::new();
    for ((kind, surface), shapes) in runs {
        let kind = kinds.get(kind).context("a shape of no kind")?;
        let surface = surfaces.get(surface).map_or("", String::as_str);
        let Some(called) = geometry::blocks(&stops(kind), surface) else {
            continue;
        };
        starts.push((triangles.len() as u32, called.to_owned()));
        for (shape, hull) in shapes {
            if hull {
                hull_faces(shape, &mut triangles)?;
            } else {
                mesh_faces(shape, &mut triangles)?;
            }
        }
    }
    Ok(Mesh::of_surfaces(triangles, starts))
}

/// What a kind of shape is there to stop, or the group it is in.
fn stops(kind: &Kv) -> String {
    let tags = kind.get("m_InteractAsStrings").list().iter().map(Kv::text);
    let tags = tags.collect::<Vec<_>>().join("_");
    let group = kind.get("m_CollisionGroupString").text();
    if !tags.is_empty() {
        tags
    } else if group.is_empty() || group.eq_ignore_ascii_case("default") {
        "group".to_owned()
    } else {
        group.to_owned()
    }
}

/// The names of the materials in a file, which only has their numbers.
fn surfaces(files: &Files, data: &Kv) -> Result<Vec<String>> {
    let book = files.find("surfaceproperties/surfaceproperties.vsurf")?;
    let book = book
        .context("CS2 has no list of materials")?
        .values(b"DATA")?;
    let named = book.get("SurfacePropertiesList").list().iter();
    let named = named
        .filter_map(|it| Some((it.get("m_nameHash").int()?, it.get("surfacePropertyName"))))
        .collect::<HashMap<_, _>>();
    let numbers = data.get("m_surfacePropertyHashes").list().iter();
    let name = |number: &Kv| {
        named
            .get(&number.int()?)
            .map(|name| name.text().to_lowercase())
    };
    Ok(numbers
        .map(|number| name(number).unwrap_or_default())
        .collect())
}

fn corners(shape: &Kv, name: &str) -> Vec<Corner> {
    let groups = shape.get(name).blob().chunks_exact(12);
    groups
        .map(|bytes| {
            std::array::from_fn(|axis| {
                let at = axis * 4;
                f32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
            })
        })
        .collect()
}

fn mesh_faces(shape: &Kv, triangles: &mut Vec<[Corner; 3]>) -> Result<()> {
    let corners = corners(shape, "m_Vertices");
    for bytes in shape.get("m_Triangles").blob().chunks_exact(12) {
        let corner = |place: usize| {
            let at = place * 4;
            let index =
                u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
            corners.get(index as usize).copied()
        };
        let triangle = corner(0).zip(corner(1)).zip(corner(2));
        let ((a, b), c) = triangle.context("a wall without a corner")?;
        triangles.push([a, b, c]);
    }
    Ok(())
}

/// Faces are walked along their edges: each knows the next one and where it starts.
fn hull_faces(shape: &Kv, triangles: &mut Vec<[Corner; 3]>) -> Result<()> {
    let positions = if shape.has("m_VertexPositions") {
        "m_VertexPositions"
    } else {
        "m_Vertices"
    };
    let corners = corners(shape, positions);
    let edges = shape.get("m_Edges").blob();
    let edge = |index: u8| {
        let at = usize::from(index) * 4;
        let edge = edges.get(at..at + 4).context("a wall without an edge")?;
        let corner = corners.get(usize::from(edge[2]));
        anyhow::Ok((edge[0], *corner.context("a wall without a corner")?))
    };
    for first in shape.get("m_Faces").blob() {
        let (mut next, a) = edge(*first)?;
        let mut steps = 0;
        while next != *first {
            let (after, b) = edge(next)?;
            if after == *first {
                break;
            }
            triangles.push([a, b, edge(after)?.1]);
            next = after;
            steps += 1;
            ensure!(steps < 256, "a wall that never ends");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn a_square_is_two_triangles() {
        let corners = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0_f32]];
        let corners = corners.iter().flat_map(|[x, y]| [*x, *y, 0.0]);
        let table = |entries: Vec<(&str, Vec<u8>)>| {
            let entries = entries.into_iter();
            Kv::Table(
                entries
                    .map(|(name, bytes)| (Arc::from(name), Kv::Blob(bytes)))
                    .collect(),
            )
        };
        let hull = |faces: Vec<u8>, last: u8| {
            table(vec![
                (
                    "m_Vertices",
                    corners.clone().flat_map(f32::to_le_bytes).collect(),
                ),
                (
                    "m_Edges",
                    vec![1, 0, 0, 0, 2, 0, 1, 0, 3, 0, 2, 0, last, 0, 3, 0],
                ),
                ("m_Faces", faces),
            ])
        };
        let mut triangles = Vec::new();
        hull_faces(&hull(vec![0], 0), &mut triangles).unwrap();
        assert_eq!(triangles.len(), 2);
        assert_eq!(triangles[1][2], [0.0, 1.0, 0.0]);
        assert!(hull_faces(&hull(vec![9], 0), &mut triangles).is_err());
        assert!(hull_faces(&hull(vec![0], 1), &mut triangles).is_err());
    }

    #[test]
    fn shapes_are_called_after_what_they_stop() {
        let text = |text: &str| Kv::Text(Arc::from(text));
        let kind = |group: &str, tags: &[&str]| {
            Kv::Table(vec![
                ("m_CollisionGroupString".into(), text(group)),
                (
                    "m_InteractAsStrings".into(),
                    Kv::List(tags.iter().map(|tag| text(tag)).collect()),
                ),
            ])
        };
        assert_eq!(stops(&kind("Default", &[])), "group");
        assert_eq!(
            stops(&kind("ConditionallySolid", &["npcclip", "playerclip"])),
            "npcclip_playerclip"
        );
        assert_eq!(stops(&kind("Debris", &[])), "Debris");
    }
}
