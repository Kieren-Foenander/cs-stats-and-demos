//! Puts pieces of models into one list of vertices, sorted by what they are
//! drawn with.

use std::rc::Rc;

use ahash::HashMap;
use anyhow::{Context, Result};
use serde::Serialize;

use super::super::material::Material;
use super::super::model::{Draw, Field, Mesh, Vertices};
use super::light::{Lighting, to_gamma, to_linear};

const INCH: f64 = 0.0254;
const METRES: f32 = 0.0254;
/// How large a part of the map may be drawn in one go, in inches.
const CELL: f64 = 2048.0;
/// How far overlays are lifted off the surface they lie on, in metres.
const LIFT: f32 = 0.01;

/// Three rows of a matrix; the fourth is always 0, 0, 0, 1.
pub type Matrix = [[f64; 4]; 3];
pub const STILL: Matrix = [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
];

pub fn times(a: &Matrix, b: &Matrix) -> Matrix {
    std::array::from_fn(|row| {
        std::array::from_fn(|column| {
            let sum = (0..3).map(|k| a[row][k] * b[k][column]).sum::<f64>();
            sum + if column == 3 { a[row][3] } else { 0.0 }
        })
    })
}

pub fn determinant([a, b, c]: &Matrix) -> f64 {
    a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
        + a[2] * (b[0] * c[1] - b[1] * c[0])
}

/// The game's x, y and z (z is up) as the website's, which has y up.
fn scene([x, y, z]: [f64; 3]) -> [f64; 3] {
    [y, z, x]
}

/// One piece of a model, somewhere on the map.
pub struct Piece<'a> {
    pub mesh: &'a Mesh,
    pub draw: &'a Draw,
    pub material: Rc<Material>,
    pub at: &'a Matrix,
    pub tint: [f32; 4],
    pub lightmap: [f32; 2],
    pub probed: bool,
}

/// Every vertex's numbers, one list for each kind.
#[derive(Default)]
pub struct Lists {
    pub position: Vec<f32>,
    uv: Vec<f32>,
    uv2: Vec<f32>,
    normal: Vec<i16>,
    frame: Vec<i16>,
    light: Vec<u16>,
    paint: Vec<u8>,
    shade: Vec<u8>,
    tint: Vec<u8>,
}

/// Triangles that are drawn together.
#[derive(Serialize)]
pub struct Group {
    material: usize,
    lightmap: bool,
    cubemap: i32,
    probe: i32,
    pub start: usize,
    pub count: usize,
    pub low: [f64; 3],
    pub high: [f64; 3],
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Key {
    material: usize,
    lightmap: bool,
    cubemap: i32,
    probe: i32,
    cell: [i32; 2],
}

struct Gathered {
    material: usize,
    lightmap: bool,
    cubemap: i32,
    probe: i32,
    corners: Vec<u32>,
}

#[derive(Default)]
pub struct Shapes {
    pub materials: Vec<Rc<Material>>,
    names: HashMap<String, usize>,
    pub lists: Lists,
    groups: Vec<Gathered>,
    known: HashMap<Key, usize>,
}

type Column<'a> = (&'a Vertices, &'a Field);

/// Which list holds what a piece needs.
struct Columns<'a> {
    position: Column<'a>,
    normal: Option<Column<'a>>,
    tangent: Option<Column<'a>>,
    /// Pairs of texture coordinates, in order.
    uvs: Vec<Column<'a>>,
    paint: Option<Column<'a>>,
    shade: Option<Column<'a>>,
}

impl<'a> Columns<'a> {
    fn find(piece: &Piece<'a>) -> Result<Self> {
        let lists = piece.draw.vertices.iter();
        let lists = lists.filter_map(|list| piece.mesh.vertices.get(*list));
        let all = lists
            .filter(|list| list.count > 0)
            .flat_map(|list| list.fields.iter().map(move |field| (list, field)))
            .collect::<Vec<_>>();
        let find = |name: &str, parts: usize, index: usize| {
            all.iter().copied().rfind(|(_, field)| {
                field.name == name && field.parts() == parts && field.index == index
            })
        };
        let pairs = all.iter().copied();
        Ok(Self {
            position: find("POSITION", 3, 0).context("a piece without a shape")?,
            normal: all
                .iter()
                .copied()
                .rfind(|(_, field)| field.name == "NORMAL"),
            tangent: find("TANGENT", 4, 0),
            uvs: pairs
                .filter(|(_, field)| field.name == "TEXCOORD" && field.parts() == 2)
                .collect(),
            paint: find("TEXCOORD", 4, 4),
            shade: find("COLOR", 4, 0).filter(|_| !piece.material.sways()),
        })
    }

    /// The second pair of texture coordinates and those of the lightmap, which
    /// the game keeps last.
    fn light(&self, merged: bool) -> (Option<Column<'a>>, Option<Column<'a>>) {
        let (first, last) = (self.uvs.get(1).copied(), self.uvs.get(2).copied());
        if last.is_some() {
            return (first, last.filter(|_| merged));
        }
        match first {
            Some((list, field)) if merged && list.inside(field) => (None, first),
            _ => (first, None),
        }
    }
}

fn byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// What a material leaves of the colours a piece was given.
fn tint(piece: &Piece) -> [u8; 4] {
    let mut color: [f32; 4] = std::array::from_fn(|part| match part {
        3 => piece.tint[3] * piece.draw.alpha,
        _ => to_linear(piece.tint[part] * to_gamma(piece.draw.tint[part])),
    });
    if let Some(amount) = piece.material.float("g_flModelTintAmount") {
        color = color.map(|value| 1.0 + (value - 1.0) * amount);
    }
    if let Some(own) = piece.material.vector("g_vColorTint") {
        color = std::array::from_fn(|part| match part {
            3 => 1.0,
            _ => color[part] * to_linear(own[part]),
        });
    }
    let color = color.map(|value| value.clamp(0.0, 1.0));
    let [r, g, b] = [0, 1, 2].map(|part| byte(to_gamma(color[part])));
    [r, g, b, byte(color[3])]
}

impl Shapes {
    pub fn add(&mut self, piece: &Piece, lighting: &Lighting) -> Result<()> {
        let material = *self
            .names
            .entry(piece.material.name.clone())
            .or_insert_with(|| {
                self.materials.push(piece.material.clone());
                self.materials.len() - 1
            });
        // Pieces share long lists, so each keeps only the vertices it draws.
        let mut corners = piece.mesh.corners(piece.draw)?;
        let first = corners.iter().min().copied().unwrap_or(0);
        let last = corners.iter().max().copied().unwrap_or(0);
        let mut places = vec![u32::MAX; (last - first) as usize + 1];
        let mut used = Vec::new();
        for corner in &mut corners {
            let place = &mut places[(*corner - first) as usize];
            if *place == u32::MAX {
                *place = used.len() as u32;
                used.push(*corner);
            }
            *corner = *place;
        }
        let base = u32::try_from(self.lists.position.len() / 3)?;
        let placed = *piece.at != STILL;
        let lit = self.vertices(piece, &used, !placed && !piece.probed)?;
        self.triangles(&corners, base, material, lit, piece.at, placed, lighting);
        Ok(())
    }

    /// Adds vertices and says whether they have a place in the lightmap.
    fn vertices(&mut self, piece: &Piece, used: &[u32], merged: bool) -> Result<bool> {
        let columns = Columns::find(piece)?;
        let (second, light) = columns.light(merged);
        let scale = |(_, field): &Column| {
            if piece.draw.lightmapped && piece.material.lit_by(field.index) {
                piece.lightmap
            } else {
                [1.0; 2]
            }
        };
        let (second_scale, light_scale) = (
            second.as_ref().map_or([1.0; 2], scale),
            light.as_ref().map_or([1.0; 2], scale),
        );
        let first_scale = columns.uvs.first().map_or([1.0; 2], scale);
        let lift = if piece.material.overlays() { LIFT } else { 0.0 };
        let mirrored = determinant(piece.at) < 0.0;
        let tint = tint(piece);
        let pair = |column: Option<&Column>, scale: [f32; 2], vertex: usize| {
            column.map_or([0.0; 2], |(list, field)| {
                let [u, v] = list.get(field, vertex);
                [u * scale[0], v * scale[1]]
            })
        };
        let turned = |[x, y, z]: [f32; 3]| {
            let [x, y, z] = [x, y, z].map(f64::from);
            let out = piece.at.map(|row| row[0] * x + row[1] * y + row[2] * z);
            let length = out.iter().map(|part| part * part).sum::<f64>().sqrt();
            let length = if length > 0.0 { length } else { 1.0 };
            scene(out).map(|part| (part / length * 32767.0).round() as i16)
        };
        let lists = &mut self.lists;
        for vertex in used.iter().map(|vertex| *vertex as usize) {
            let (list, field) = columns.position;
            let mut position = list.get::<3>(field, vertex).map(|value| value * METRES);
            let (mut normal, mut frame) = ([0; 3], [0; 4]);
            if let Some((list, field)) = columns.normal {
                let (way, across) = list.frame(field, vertex);
                for (value, way) in position.iter_mut().zip(way) {
                    *value += way * lift;
                }
                normal = turned(way);
                let across = across.or_else(|| {
                    let (list, field) = columns.tangent?;
                    Some(list.get::<4>(field, vertex))
                });
                if let Some([x, y, z, side]) = across {
                    let [x, y, z] = turned([x, y, z]);
                    let side = if (side < 0.0) == mirrored {
                        32767
                    } else {
                        -32767
                    };
                    frame = [x, y, z, side];
                }
            }
            let [x, y, z] = position.map(f64::from);
            let at = piece
                .at
                .map(|row| row[0] * x + row[1] * y + row[2] * z + row[3] * f64::from(METRES));
            lists.position.extend(scene(at).map(|value| value as f32));
            lists
                .uv
                .extend(pair(columns.uvs.first(), first_scale, vertex));
            lists
                .uv2
                .extend(pair(second.as_ref(), second_scale, vertex));
            lists.normal.extend(normal);
            lists.frame.extend(frame);
            lists.light.extend(
                pair(light.as_ref(), light_scale, vertex)
                    .map(|value| (f64::from(value.clamp(0.0, 1.0)) * 65535.0).round() as u16),
            );
            lists
                .paint
                .extend(columns.paint.map_or([0, 0, 0, 255], |(list, field)| {
                    list.get::<4>(field, vertex).map(byte)
                }));
            lists
                .shade
                .extend(columns.shade.map_or([255; 4], |(list, field)| {
                    list.get::<4>(field, vertex).map(byte)
                }));
            lists.tint.extend(tint);
        }
        Ok(light.is_some())
    }

    #[expect(clippy::too_many_arguments, reason = "one step of `add`")]
    fn triangles(
        &mut self,
        corners: &[u32],
        base: u32,
        material: usize,
        lit: bool,
        at: &Matrix,
        placed: bool,
        lighting: &Lighting,
    ) {
        let position = &self.lists.position;
        let point = |vertex: u32, axis: usize| f64::from(position[vertex as usize * 3 + axis]);
        // The game's x is the website's z, and so on.
        let own = |[x, y, z]: [f64; 3]| [z / INCH, x / INCH, y / INCH];
        // A placed prop is lit as one object, merged pieces by where they are.
        let whole = placed.then(|| {
            let last = (position.len() / 3) as u32;
            let middle = [0, 1, 2].map(|axis| {
                let (low, high) = (base..last)
                    .map(|vertex| point(vertex, axis))
                    .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), value| {
                        (low.min(value), high.max(value))
                    });
                (low + high) / 2.0
            });
            lighting.asking().surroundings(own(middle))
        });
        let turned = determinant(at) < 0.0;
        let mut last: Option<(Key, usize)> = None;
        let mut asked = lighting.asking();
        for corner in corners.chunks_exact(3) {
            let [a, b, c] = [corner[0], corner[1], corner[2]].map(|corner| corner + base);
            let corners = if turned { [a, c, b] } else { [a, b, c] };
            let middle = own([0, 1, 2].map(|axis| {
                corners
                    .iter()
                    .map(|corner| point(*corner, axis))
                    .sum::<f64>()
                    / 3.0
            }));
            let (cubemap, probe) = whole.unwrap_or_else(|| asked.surroundings(middle));
            // Merged pieces without a place in the lightmap all point at its corner.
            let lightmap = lit
                && corners.iter().any(|corner| {
                    let at = *corner as usize * 2;
                    self.lists.light[at..at + 2] != [0, 0]
                });
            let key = Key {
                material,
                lightmap,
                cubemap,
                probe: if lightmap { -1 } else { probe },
                cell: [0, 1].map(|axis| (middle[axis] / CELL).floor() as i32),
            };
            let group = match last {
                Some((known, group)) if known == key => group,
                _ => *self.known.entry(key).or_insert_with(|| {
                    self.groups.push(Gathered {
                        material,
                        lightmap,
                        cubemap,
                        probe,
                        corners: Vec::new(),
                    });
                    self.groups.len() - 1
                }),
            };
            last = Some((key, group));
            self.groups[group].corners.extend(corners);
        }
    }

    /// The triangles in the order they are drawn, and what is drawn with what.
    pub fn sorted(&mut self) -> (Vec<Group>, Vec<u32>) {
        let mut gathered = std::mem::take(&mut self.groups);
        gathered.sort_by_key(|group| group.material);
        let mut order = Vec::with_capacity(gathered.iter().map(|group| group.corners.len()).sum());
        let position = &self.lists.position;
        let groups = gathered.into_iter().map(|group| {
            let (mut low, mut high) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
            for corner in &group.corners {
                let at = &position[*corner as usize * 3..][..3];
                for axis in 0..3 {
                    low[axis] = low[axis].min(at[axis]);
                    high[axis] = high[axis].max(at[axis]);
                }
            }
            let round = |value: f32| (f64::from(value) * 1000.0).round() / 1000.0;
            let start = order.len();
            order.extend(&group.corners);
            Group {
                material: group.material,
                lightmap: group.lightmap,
                cubemap: group.cubemap,
                probe: group.probe,
                start,
                count: group.corners.len(),
                low: low.map(round),
                high: high.map(round),
            }
        });
        let groups = groups.collect();
        (groups, order)
    }
}

impl Lists {
    pub fn into_bytes(self) -> Vec<Vec<u8>> {
        // Lists of floats have to start on a multiple of four.
        let whole = |mut bytes: Vec<u8>| {
            bytes.resize(bytes.len().next_multiple_of(4), 0);
            bytes
        };
        let floats = |list: Vec<f32>| list.into_iter().flat_map(f32::to_le_bytes).collect();
        let halves = |list: Vec<i16>| {
            let bytes = list.into_iter().flat_map(i16::to_le_bytes);
            whole(bytes.collect())
        };
        vec![
            floats(self.position),
            floats(self.uv),
            floats(self.uv2),
            halves(self.normal),
            halves(self.frame),
            self.light.into_iter().flat_map(u16::to_le_bytes).collect(),
            self.paint,
            self.shade,
            self.tint,
        ]
    }
}
