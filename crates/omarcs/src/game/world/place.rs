//! Finds everything there is to draw on a map, and where it stands.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use anyhow::{Context, Result};

use super::super::files::Files;
use super::super::kv3::Kv;
use super::super::model::{Draw, Mesh, Model};
use super::build::{Matrix, Piece, STILL, Shapes, times};
use super::entities::{self, Entity};
use super::light::Lighting;

/// Means the whole model instead of one of its pieces.
const ALL: i64 = 0xffff_ffff;

struct Placing<'a> {
    files: &'a Files,
    lighting: &'a Lighting,
    shapes: &'a mut Shapes,
    /// How much larger the lightmap is than what the vertices say.
    lightmap: [f32; 2],
    models: RefCell<HashMap<String, Option<Rc<Model>>>>,
}

/// A material in place of another: on which mesh, which piece, and its name.
type Swap<'a> = (i64, i64, &'a str);

pub fn map(files: &Files, map: &str, lighting: &Lighting, shapes: &mut Shapes) -> Result<()> {
    let world = files
        .find(&format!("maps/{map}/world.vwrld"))?
        .context("there is no such map")?
        .values(b"DATA")?;
    let light = world.get("m_worldLightingInfo");
    let scale = light.get("m_vLightmapUvScale").floats::<2>();
    let scale = scale.filter(|_| light.get("m_nLightmapVersionNumber").int() == Some(8));
    let mut placing = Placing {
        files,
        lighting,
        shapes,
        lightmap: scale
            .unwrap_or([1.0; 2])
            .map(|scale| if scale > 0.0 { scale } else { 1.0 }),
        models: RefCell::default(),
    };
    for node in world.get("m_worldNodes").list() {
        let name = format!("{}.vwnod", node.get("m_worldNodePrefix").text());
        if let Some(node) = files.find(&name)? {
            placing.node(&node.values(b"DATA")?)?;
        }
    }
    for list in world.get("m_entityLumps").list() {
        placing.entities(list.text(), &STILL, &mut HashMap::new(), &mut Vec::new())?;
    }
    Ok(())
}

impl Placing<'_> {
    fn model(&self, name: &str) -> Result<Option<Rc<Model>>> {
        if let Some(known) = self.models.borrow().get(name) {
            return Ok(known.clone());
        }
        let model = self.read(name)?.map(Rc::new);
        let mut models = self.models.borrow_mut();
        models.insert(name.to_owned(), model.clone());
        Ok(model)
    }

    fn read(&self, name: &str) -> Result<Option<Model>> {
        self.files
            .find(name)?
            .map(|file| Model::read(self.files, &file).context(name.to_owned()))
            .transpose()
    }

    fn node(&mut self, node: &Kv) -> Result<()> {
        let mut swaps = HashMap::<i64, Vec<Swap>>::new();
        for swap in node.get("m_materialOverrides").list() {
            let number = |name| swap.get(name).int().unwrap_or(ALL) & ALL;
            let object = swaps.entry(number("m_nSceneObjectIndex")).or_default();
            object.push((
                number("m_nSubSceneObject"),
                number("m_nDrawCallIndex"),
                swap.get("m_pMaterial").text(),
            ));
        }
        for (index, object) in node.get("m_sceneObjects").list().iter().enumerate() {
            let name = object.get("m_renderableModel").text();
            let Some(model) = self.model(name)? else {
                continue;
            };
            let tint = object
                .get("m_vTintColor")
                .floats()
                .filter(|tint| *tint != [0.0; 4])
                .unwrap_or([1.0; 4]);
            let at = matrix(object.get("m_vTransform")).unwrap_or(STILL);
            let swaps = swaps.get(&(index as i64)).map_or(&[][..], Vec::as_slice);
            self.place(name, &model, &at, tint, object.get("m_skin").text(), swaps)?;
        }
        for object in node.get("m_aggregateSceneObjects").list() {
            // Merged for this one place, so nothing else needs them again.
            let name = object.get("m_renderableModel").text();
            if let Some(model) = self.read(name)? {
                self.fragments(name, &model, object)?;
            }
        }
        Ok(())
    }

    fn place(
        &mut self,
        name: &str,
        model: &Model,
        at: &Matrix,
        tint: [f32; 4],
        look: &str,
        swaps: &[Swap],
    ) -> Result<()> {
        for mesh in model.meshes.iter().filter(|mesh| !model.moves(mesh)) {
            for (index, draw) in mesh.draws.iter().enumerate() {
                let swap = swaps.iter().find(|(place, piece, material)| {
                    !material.is_empty()
                        && (*piece == ALL
                            || (*place == mesh.index as i64 && *piece == index as i64))
                });
                let material = match swap {
                    Some((_, _, material)) => material,
                    None => model.dressed(look, &draw.material),
                };
                self.draw(
                    &format!("{name}.{}", mesh.name),
                    mesh,
                    draw,
                    material,
                    at,
                    tint,
                )?;
            }
        }
        Ok(())
    }

    fn fragments(&mut self, name: &str, model: &Model, object: &Kv) -> Result<()> {
        let Some(mesh) = model.meshes.first() else {
            return Ok(());
        };
        let pieces = object.get("m_aggregateMeshes").list();
        let setup = |piece: &Kv| piece.get("m_nLODSetupIndex").int().unwrap_or(-1);
        let level = |piece: &Kv| piece.get("m_nLODGroupMask").int().unwrap_or(0);
        let mut levels = HashMap::<i64, i64>::new();
        for piece in pieces {
            *levels.entry(setup(piece)).or_default() |= level(piece);
        }
        let mut places = object.get("m_fragmentTransforms").list().iter();
        for piece in pieces {
            let mut at = STILL;
            if piece.get("m_bHasTransform").yes() {
                at = places
                    .next()
                    .and_then(matrix)
                    .context("a piece without a place")?;
                if super::build::determinant(&at) == 0.0 {
                    continue;
                }
            }
            // Only what is seen from close by.
            let all = levels[&setup(piece)];
            if level(piece) != 0 && level(piece) & all & all.wrapping_neg() == 0 {
                continue;
            }
            let index = piece.get("m_nDrawCallIndex").index();
            let draw = index.and_then(|index| mesh.draws.get(index));
            let draw = draw.context("a piece that is not in its model")?;
            let [r, g, b] = piece
                .get("m_vTintColor")
                .floats::<3>()
                .map_or([1.0; 3], |tint| tint.map(|value| value / 255.0));
            self.draw(name, mesh, draw, &draw.material, &at, [r, g, b, 1.0])?;
        }
        Ok(())
    }

    fn draw(
        &mut self,
        name: &str,
        mesh: &Mesh,
        draw: &Draw,
        material: &str,
        at: &Matrix,
        tint: [f32; 4],
    ) -> Result<()> {
        let Some(material) = self.files.material(material)? else {
            return Ok(());
        };
        if material.tool {
            return Ok(());
        }
        let piece = Piece {
            mesh,
            draw,
            material,
            at,
            tint,
            lightmap: self.lightmap,
            // Pieces lit by probes say so in their name.
            probed: name
                .split("_lp")
                .skip(1)
                .any(|rest| rest.starts_with(|letter: char| letter.is_ascii_digit())),
        };
        self.shapes
            .add(&piece, self.lighting)
            .with_context(|| name.to_owned())
    }

    fn entities(
        &mut self,
        list: &str,
        parent: &Matrix,
        below: &mut HashMap<String, String>,
        visited: &mut Vec<String>,
    ) -> Result<()> {
        let Some(list) = entities::list(self.files, list)? else {
            return Ok(());
        };
        for child in list.below {
            if let Some(list) = entities::list(self.files, &child)? {
                below.entry(list.name).or_insert(child);
            }
        }
        for entity in &list.entities {
            let name = entity.text("model");
            if !entity.is("csgo_player_previewmodel")
                && let Some(model) = self.model(name)?
            {
                let at = times(parent, &standing(entity, true));
                let [r, g, b] = entity.color("rendercolor").unwrap_or([1.0; 3]);
                let amount = entity.get("renderamt").int().unwrap_or(255) & 255;
                let tint = [r, g, b, amount as f32 / 255.0];
                self.place(name, &model, &at, tint, entity.text("skin"), &[])?;
            }
            if entity.is("point_template") {
                let name = entity.text("entitylumpname").to_owned();
                if let Some(list) = below.get(&name).cloned()
                    && !visited.contains(&name)
                {
                    visited.push(name);
                    let at = times(parent, &standing(entity, false));
                    self.entities(&list, &at, below, visited)?;
                }
            }
        }
        Ok(())
    }
}

/// Three rows of four numbers, in a list each or all in one.
fn matrix(given: &Kv) -> Option<Matrix> {
    let rows = given.list();
    if rows.len() >= 12 {
        let all = given.floats::<12>()?;
        return Some(std::array::from_fn(|row| {
            std::array::from_fn(|column| f64::from(all[row * 4 + column]))
        }));
    }
    let mut out = STILL;
    for (row, given) in out.iter_mut().zip(rows) {
        *row = given.floats::<4>()?.map(f64::from);
    }
    (rows.len() >= 3).then_some(out)
}

/// Where an entity stands and which way it is turned.
fn standing(entity: &Entity, scaled: bool) -> Matrix {
    let three = |name: &str, otherwise: f32| {
        let value = entity.get(name).floats::<3>();
        value.unwrap_or([otherwise; 3]).map(f64::from)
    };
    let origin = three("origin", 0.0);
    let scales = if scaled {
        three("scales", 1.0)
    } else {
        [1.0; 3]
    };
    let [pitch, yaw, roll] = three("angles", 0.0).map(f64::to_radians);
    let ((sp, cp), (sy, cy), (sr, cr)) = (pitch.sin_cos(), yaw.sin_cos(), roll.sin_cos());
    let turn = [
        [cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy],
        [cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy],
        [-sp, sr * cp, cr * cp],
    ];
    std::array::from_fn(|row| {
        std::array::from_fn(|column| {
            if column == 3 {
                origin[row]
            } else {
                turn[row][column] * scales[column]
            }
        })
    })
}
