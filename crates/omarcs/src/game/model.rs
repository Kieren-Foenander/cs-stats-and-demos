//! Models: lists of vertices and the pieces drawn from them.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use std::cell::{Cell, OnceCell};
use std::f32::consts::TAU;

use anyhow::{Context, Result, bail, ensure};

use super::bytes::{slice, word};
use super::files::Files;
use super::kv3::{self, Kv};
use super::meshopt;
use super::resource::Resource;

/// What unit vectors may be off by before they count as missing.
const UNEVEN: f32 = 0.00674;

pub struct Field {
    pub name: String,
    /// Whether all of it lies between 0 and 1, once somebody asked.
    inside: OnceCell<bool>,
    pub index: usize,
    format: i64,
    offset: usize,
}

/// Vertices, each `size` bytes long.
pub struct Vertices {
    pub count: usize,
    size: usize,
    /// In the order their shader inputs are counted.
    pub fields: Vec<Field>,
    data: Vec<u8>,
}

/// One piece, drawn with a single material.
pub struct Draw {
    pub material: String,
    pub vertices: Vec<usize>,
    indices: usize,
    start: usize,
    count: usize,
    base: u32,
    pub tint: [f32; 3],
    pub alpha: f32,
    pub lightmapped: bool,
}

pub struct Mesh {
    pub name: String,
    /// Its place among the meshes of the model.
    pub index: usize,
    pub vertices: Vec<Vertices>,
    indices: Vec<Vec<u32>>,
    pub draws: Vec<Draw>,
    /// How many bones move each vertex.
    weights: i64,
    /// The way back from each of its bones when it was made.
    pub binds: Vec<[[f32; 4]; 3]>,
}

/// Which bones move each vertex, and how much of 255 each does.
pub type Pulls = Vec<[Vec<[u16; 4]>; 2]>;

pub struct Model {
    pub meshes: Vec<Mesh>,
    /// Sets of materials to choose from, the first of which it is made with.
    looks: Vec<(String, Vec<String>)>,
    bones: bool,
}

impl Vertices {
    /// The numbers of `field` for one vertex.
    pub fn get<const COUNT: usize>(&self, field: &Field, vertex: usize) -> [f32; COUNT] {
        let at = vertex * self.size + field.offset;
        let half = |place: usize| self.word16(at + place * 2);
        std::array::from_fn(|place| match field.format {
            2 | 6 | 16 | 41 => f32::from_bits(self.word32(at + place * 4)),
            10 | 34 => from_half(half(place)),
            11 | 35 => f32::from(half(place)) / 65535.0,
            13 | 37 => f32::from(half(place) as i16) / 32767.0,
            28 => f32::from(self.data[at + place]) / 255.0,
            _ => 0.0,
        })
    }

    /// Whether a pair of numbers stays within a picture, for all vertices.
    pub fn inside(&self, field: &Field) -> bool {
        *field.inside.get_or_init(|| {
            (0..self.count).all(|vertex| {
                let uv = self.get::<2>(field, vertex);
                uv.iter().all(|value| *value > -0.001 && *value < 1.001)
            })
        })
    }

    /// Four numbers of which the first three are a direction.
    pub fn whole(&self, field: &Field, vertex: usize) -> [f32; 4] {
        whole(self.get(field, vertex))
    }

    /// Numbers of `field` that are not to be read as parts of something.
    fn counts(&self, field: &Field, vertex: usize) -> Result<[u16; 8]> {
        let at = vertex * self.size + field.offset;
        let bytes = |count: usize| {
            std::array::from_fn(|place| {
                if place < count {
                    u16::from(self.data[at + place])
                } else {
                    0
                }
            })
        };
        let words = |count: usize| {
            std::array::from_fn(|place| {
                if place < count {
                    self.word16(at + place * 2)
                } else {
                    0
                }
            })
        };
        Ok(match field.format {
            28 | 30 => bytes(4),
            // These say they are wider, but hold twice as many.
            11 | 12 => bytes(8),
            4 => words(8),
            14 => words(4),
            35 => words(2).map(|word| ((u32::from(word) * 255 + 32767) / 65535) as u16),
            38 => words(2),
            other => bail!("bones are written in a way that is not known ({other})"),
        })
    }

    fn word16(&self, at: usize) -> u16 {
        u16::from_le_bytes([self.data[at], self.data[at + 1]])
    }

    fn word32(&self, at: usize) -> u32 {
        u32::from(self.word16(at)) | u32::from(self.word16(at + 2)) << 16
    }

    pub fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|field| field.name == name)
    }

    /// Which way a vertex faces, and its tangent if that is packed with it.
    pub fn frame(&self, field: &Field, vertex: usize) -> ([f32; 3], Option<[f32; 4]>) {
        let at = vertex * self.size + field.offset;
        match field.format {
            42 => {
                let (normal, tangent) = unpack_frame(self.word32(at));
                (whole(normal), Some(whole(tangent)))
            }
            28 => {
                let byte = |place: usize| f32::from(self.data[at + place]);
                let [x, y, z] = unpack_normal(byte(2), byte(3));
                let side = if byte(3) < 128.0 { -1.0 } else { 1.0 };
                (
                    whole(unpack_normal(byte(0), byte(1))),
                    Some(whole([x, y, z, side])),
                )
            }
            _ => (whole(self.get(field, vertex)), None),
        }
    }

    fn read(file: &Resource, given: &Kv) -> Result<Self> {
        let (count, size) = extent(given)?;
        let fields = given.get("m_inputLayoutFields").list().iter();
        let fields = fields
            .map(|field| {
                let name = field.get("m_pSemanticName");
                Ok(Field {
                    name: match name {
                        Kv::Blob(bytes) => String::from_utf8_lossy(bytes)
                            .trim_end_matches('\0')
                            .to_uppercase(),
                        _ => name.text().to_uppercase(),
                    },
                    inside: OnceCell::new(),
                    index: field.get("m_nSemanticIndex").index().unwrap_or(0),
                    format: field.get("m_Format").int().context("a field of vertices")?,
                    offset: field.get("m_nOffset").index().unwrap_or(0),
                })
            })
            .collect::<Result<_>>()?;
        let data = unpack(file, given, |data| meshopt::vertices(count, size, data))?;
        Self::new(count, size, fields, data)
    }

    fn new(count: usize, size: usize, mut fields: Vec<Field>, data: Vec<u8>) -> Result<Self> {
        for field in &fields {
            ensure!(
                field.offset + field.width() <= size,
                "vertices are shorter than what is in them"
            );
        }
        ensure!(data.len() >= count * size, "a vertex list is cut short");
        fields.sort_by_key(|field| (field.index, field.offset));
        Ok(Self {
            count,
            size,
            fields,
            data,
        })
    }
}

impl Field {
    /// How many numbers it has.
    pub fn parts(&self) -> usize {
        match self.format {
            2 | 4 | 10..=14 | 28 | 30 => 4,
            6 => 3,
            16 | 34..=38 => 2,
            _ => 1,
        }
    }

    fn width(&self) -> usize {
        match self.format {
            2 | 4 => 16,
            6 => 12,
            10..=16 => 8,
            _ => 4,
        }
    }
}

fn extent(given: &Kv) -> Result<(usize, usize)> {
    let read = |name| given.get(name).index().context("a list without a size");
    let (count, size) = (read("m_nElementCount")?, read("m_nElementSizeInBytes")?);
    count.checked_mul(size).context("a list is too long")?;
    Ok((count, size))
}

/// The plain bytes of a list, wherever they are and however they are packed.
fn unpack(
    file: &Resource,
    given: &Kv,
    decode: impl Fn(&[u8]) -> Result<Vec<u8>>,
) -> Result<Vec<u8>> {
    let (count, size) = extent(given)?;
    let length = count * size;
    if length == 0 {
        return Ok(Vec::new());
    }
    let inside = given.get("m_pData").blob();
    if !inside.is_empty() {
        return if inside.len() == length {
            Ok(inside.to_vec())
        } else {
            decode(inside)
        };
    }
    let block = given.get("m_nBlockIndex").index().context("a lost list")?;
    ensure!(
        !given.get("m_bCompressedZ3").yes(),
        "a list is packed in a way that is not known"
    );
    let block = file.block(block)?;
    let loose;
    let data = if given.get("m_bCompressedZSTD").yes() {
        loose = kv3::zstd(block, length)?;
        &loose
    } else {
        block
    };
    if given.get("m_bMeshoptCompressed").yes() {
        decode(data)
    } else {
        Ok(data.to_vec())
    }
}

fn as_indices(size: usize, data: &[u8]) -> Vec<u32> {
    if size == 2 {
        let pairs = data.chunks_exact(2);
        pairs
            .map(|pair| u32::from(u16::from_le_bytes([pair[0], pair[1]])))
            .collect()
    } else {
        let fours = data.chunks_exact(4);
        fours
            .map(|four| u32::from_le_bytes([four[0], four[1], four[2], four[3]]))
            .collect()
    }
}

fn wide_indices(count: usize, data: &[u8]) -> Result<Vec<u8>> {
    let indices = meshopt::indices(count, data)?;
    Ok(indices.into_iter().flat_map(u32::to_le_bytes).collect())
}

fn read_indices(file: &Resource, given: &Kv) -> Result<Vec<u32>> {
    let (count, size) = extent(given)?;
    // Unpacked they are always four bytes long.
    let packed = Cell::new(false);
    let data = unpack(file, given, |data| {
        packed.set(true);
        wide_indices(count, data)
    })?;
    Ok(as_indices(if packed.get() { 4 } else { size }, &data))
}

/// A list as the older files keep it.
struct Listed<'a> {
    count: usize,
    size: usize,
    fields: Vec<Field>,
    data: &'a [u8],
    packed: bool,
    zstd: bool,
}

impl Listed<'_> {
    /// Its plain bytes, and whether they were packed.
    fn loose(&self, decode: impl Fn(&[u8]) -> Result<Vec<u8>>) -> Result<(Vec<u8>, bool)> {
        let length = self.count.checked_mul(self.size);
        let length = length.context("a list is too long")?;
        if length <= self.data.len() {
            return Ok((self.data.to_vec(), false));
        }
        let data = if self.zstd {
            kv3::zstd(self.data, length)?
        } else {
            self.data.to_vec()
        };
        if self.packed {
            Ok((decode(&data)?, true))
        } else {
            Ok((data, false))
        }
    }
}

/// The older way to keep them, all in one block.
fn read_block(block: &[u8]) -> Result<(Vec<Vertices>, Vec<Vec<u32>>)> {
    let list = |at: usize| -> Result<Vec<Listed>> {
        let start = at + word(block, at)? as usize;
        (0..word(block, at + 4)? as usize)
            .map(|index| {
                let at = start + index * 24;
                let flags = word(block, at + 4)?;
                let names = at + 8 + word(block, at + 8)? as usize;
                let fields = (0..word(block, at + 12)? as usize)
                    .map(|field| {
                        let at = names + field * 56;
                        let name = slice(block, at, 32)?;
                        let end = name.iter().position(|byte| *byte == 0).unwrap_or(32);
                        Ok(Field {
                            name: String::from_utf8_lossy(&name[..end]).to_uppercase(),
                            inside: OnceCell::new(),
                            index: word(block, at + 32)? as usize,
                            format: i64::from(word(block, at + 36)?),
                            offset: word(block, at + 40)? as usize,
                        })
                    })
                    .collect::<Result<_>>()?;
                let data = at + 16 + word(block, at + 16)? as usize;
                let data = slice(block, data, word(block, at + 20)? as usize)?;
                Ok(Listed {
                    count: word(block, at)? as usize,
                    size: (flags & 0x03ff_ffff) as usize,
                    fields,
                    data,
                    packed: flags & 0x0400_0000 == 0,
                    zstd: flags & 0x0800_0000 != 0,
                })
            })
            .collect()
    };
    let vertices = list(0)?
        .into_iter()
        .map(|list| {
            let (data, _) = list.loose(|data| meshopt::vertices(list.count, list.size, data))?;
            Vertices::new(list.count, list.size, list.fields, data)
        })
        .collect::<Result<_>>()?;
    let indices = list(8)?
        .into_iter()
        .map(|list| {
            let (data, packed) = list.loose(|data| wide_indices(list.count, data))?;
            Ok(as_indices(if packed { 4 } else { list.size }, &data))
        })
        .collect::<Result<_>>()?;
    Ok((vertices, indices))
}

impl Mesh {
    fn read(file: &Resource, data: &Kv, buffers: &Kv, name: String, index: usize) -> Result<Self> {
        let (vertices, indices) = if buffers.has("m_vertexBuffers") {
            let vertices = buffers.get("m_vertexBuffers").list().iter();
            let indices = buffers.get("m_indexBuffers").list().iter();
            (
                vertices
                    .map(|given| Vertices::read(file, given))
                    .collect::<Result<_>>()?,
                indices
                    .map(|given| read_indices(file, given))
                    .collect::<Result<_>>()?,
            )
        } else {
            let block = match buffers.get("vbib_block").index() {
                Some(block) => file.block(block)?,
                None => file.named(b"VBIB").context("a mesh without vertices")?,
            };
            read_block(block)?
        };
        let objects = data.get("m_sceneObjects").list().iter();
        let draws = objects
            .flat_map(|object| object.get("m_drawCalls").list())
            .map(Draw::read)
            .collect::<Result<_>>()?;
        let bones = data.get("m_skeleton").get("m_bones").list().iter();
        let binds = bones.map(|bone| {
            let [a, b, c, d, e, f, g, h, i, j, k, l] = bone.get("m_invBindPose").floats()?;
            Some([[a, b, c, d], [e, f, g, h], [i, j, k, l]])
        });
        Ok(Self {
            name,
            index,
            binds: binds.collect::<Option<_>>().unwrap_or_default(),
            vertices,
            indices,
            draws,
            weights: data
                .get("m_skeleton")
                .get("m_nBoneWeightCount")
                .int()
                .unwrap_or(0),
        })
    }

    /// The corners of a piece's triangles, by place in each of its lists.
    pub fn corners(&self, draw: &Draw) -> Result<Vec<u32>> {
        let list = self.indices.get(draw.indices).context("a lost list")?;
        let end = draw.start.checked_add(draw.count);
        let corners = end
            .and_then(|end| list.get(draw.start..end))
            .context("a piece has more corners than there are")?;
        let fewest = draw.vertices.iter().filter_map(|list| {
            let count = self.vertices.get(*list)?.count;
            (count > 0).then_some(count)
        });
        let fewest = fewest.min().unwrap_or(0);
        corners
            .iter()
            .map(|corner| {
                let corner = corner + draw.base;
                ensure!((corner as usize) < fewest, "a corner without a vertex");
                Ok(corner)
            })
            .collect()
    }

    /// Which of a model's bones move these vertices. `bones` says which ones
    /// those of the mesh are.
    pub fn pulls(&self, list: &Vertices, bones: &[usize], used: &[usize]) -> Result<Option<Pulls>> {
        let Some(places) = list.field("BLENDINDICES") else {
            return Ok(None);
        };
        let weights = list
            .field("BLENDWEIGHT")
            .or_else(|| list.field("BLENDWEIGHTS"));
        // Without weights all pull alike.
        let most = (self.weights.clamp(1, 8)) as usize;
        let alike = std::array::from_fn(|place| if place < most { 255 / most as u16 } else { 0 });
        let mut pulls = vec![[Vec::new(), Vec::new()]; if most > 4 { 2 } else { 1 }];
        for vertex in used {
            let mut places = list.counts(places, *vertex)?;
            let mut weights = match weights {
                Some(field) => list.counts(field, *vertex)?,
                None => alike,
            };
            for (place, weight) in places.iter_mut().zip(&mut weights) {
                let bone = bones.get(usize::from(*place));
                *place = match bone.filter(|_| *weight > 0) {
                    Some(bone) => u16::try_from(*bone)?,
                    None => 0,
                };
            }
            // No bone may pull twice.
            for later in (1..8).rev() {
                if weights[later] == 0 {
                    continue;
                }
                let first = places.iter().position(|place| *place == places[later]);
                if let Some(first) = first.filter(|first| *first < later) {
                    weights[first] += weights[later];
                    (weights[later], places[later]) = (0, 0);
                }
            }
            for (set, [some, pull]) in pulls.iter_mut().enumerate() {
                let at = |all: &[u16; 8]| std::array::from_fn(|place| all[set * 4 + place]);
                some.push(at(&places));
                pull.push(at(&weights));
            }
        }
        Ok(Some(pulls))
    }

    /// Whether bones move all of it.
    fn rigged(&self) -> bool {
        self.weights > 0
            && self.draws.iter().all(|draw| {
                draw.vertices.iter().any(|list| {
                    self.vertices
                        .get(*list)
                        .is_some_and(|list| list.field("BLENDINDICES").is_some())
                })
            })
    }
}

impl Draw {
    fn read(given: &Kv) -> Result<Self> {
        let number = |name| given.get(name).index().context("a piece lacks numbers");
        let kind = given.get("m_nPrimitiveType");
        if !(kind.text() == "RENDER_PRIM_TRIANGLES" || kind.int() == Some(5)) {
            bail!("a piece is not made of triangles");
        }
        let material = given.get("m_material").text();
        Ok(Self {
            material: if material.is_empty() {
                given.get("m_pMaterial").text()
            } else {
                material
            }
            .to_owned(),
            vertices: given
                .get("m_vertexBuffers")
                .list()
                .iter()
                .map(|list| list.get("m_hBuffer").index().context("a lost list"))
                .collect::<Result<_>>()?,
            indices: given
                .get("m_indexBuffer")
                .get("m_hBuffer")
                .index()
                .context("a lost list")?,
            start: number("m_nStartIndex")?,
            count: number("m_nIndexCount")?,
            base: u32::try_from(number("m_nBaseVertex")?)?,
            tint: given.get("m_vTintColor").floats().unwrap_or([1.0; 3]),
            alpha: given
                .get("m_flAlpha")
                .float()
                .map_or(1.0, |value| value as f32),
            lightmapped: given.get("m_bHasBakedLightingFromLightMap").yes(),
        })
    }
}

impl Model {
    /// Reads the most detailed meshes of a model.
    pub fn read(files: &Files, file: &Resource) -> Result<Self> {
        let data = file.values(b"DATA")?;
        let masks = data.get("m_refLODGroupMasks").list().iter();
        let masks = masks
            .map(|mask| mask.int().unwrap_or(0))
            .collect::<Vec<_>>();
        let level = masks
            .iter()
            .fold(0, |all, mask| all | mask)
            .trailing_zeros();
        let near = |index: usize| {
            masks
                .get(index)
                .is_none_or(|mask| level < 64 && mask >> level & 1 == 1)
        };
        let mut meshes = Vec::new();
        if file.named(b"CTRL").is_some() {
            for given in file.values(b"CTRL")?.get("embedded_meshes").list() {
                let either = |new, old| {
                    let value = given.get(new);
                    if *value == Kv::Null {
                        given.get(old)
                    } else {
                        value
                    }
                };
                let index = either("m_nMeshIndex", "mesh_index").index().unwrap_or(0);
                if !near(index) {
                    continue;
                }
                let block = either("m_nDataBlock", "data_block").index();
                let data = kv3::read(file.block(block.context("a mesh without data")?)?)?;
                let name = either("m_Name", "name").text().to_owned();
                meshes.push(Mesh::read(file, &data, given, name, index)?);
            }
        }
        for (index, name) in data.get("m_refMeshes").list().iter().enumerate() {
            let name = name.text();
            if name.is_empty() || !near(index) {
                continue;
            }
            let Some(file) = files.find(name)? else {
                continue;
            };
            let data = file.values(b"DATA")?;
            meshes.push(Mesh::read(&file, &data, &data, name.to_owned(), index)?);
        }
        let looks = data.get("m_materialGroups").list().iter();
        Ok(Self {
            meshes,
            looks: looks
                .map(|look| {
                    let materials = look.get("m_materials").list().iter();
                    (
                        look.get("m_name").text().to_owned(),
                        materials.map(|name| name.text().to_owned()).collect(),
                    )
                })
                .collect(),
            bones: !data
                .get("m_modelSkeleton")
                .get("m_boneName")
                .list()
                .is_empty(),
        })
    }

    /// The material that takes the place of another in a look of this name.
    pub fn dressed<'a>(&'a self, look: &str, material: &'a str) -> &'a str {
        let place = self.looks.iter().position(|(name, _)| name == look);
        let Some(look) = place.filter(|place| *place > 0) else {
            return material;
        };
        let place = self.looks[0].1.iter().rposition(|name| name == material);
        place
            .and_then(|place| self.looks[look].1.get(place))
            .map_or(material, |name| name)
    }

    /// Which of the model's bones those of a mesh are, by the model's `data`.
    pub fn remap(data: &Kv, mesh: &Mesh) -> Option<Vec<usize>> {
        let starts = data.get("m_remappingTableStarts").list();
        let table = data.get("m_remappingTable").list();
        let start = starts.get(mesh.index)?.index()?;
        let end = starts.get(mesh.index + 1).and_then(Kv::index);
        let bones = table.get(start..end.unwrap_or(table.len()))?;
        // One that is not in the model finds nothing later on.
        let bones = bones.iter().map(|bone| bone.index().unwrap_or(usize::MAX));
        Some(bones.collect())
    }

    /// Whether a mesh hangs on bones instead of standing where it is put.
    pub fn moves(&self, mesh: &Mesh) -> bool {
        self.bones && mesh.rigged()
    }
}

fn from_half(half: u16) -> f32 {
    let sign = if half & 0x8000 == 0 { 1.0 } else { -1.0 };
    let (power, part) = (i32::from(half >> 10 & 31), f32::from(half & 0x3ff));
    sign * match power {
        0 => part * 2.0_f32.powi(-24),
        31 => f32::INFINITY,
        _ => (part + 1024.0) * 2.0_f32.powi(power - 25),
    }
}

fn normalized([x, y, z]: [f32; 3]) -> [f32; 3] {
    let length = (x * x + y * y + z * z).sqrt();
    [x / length, y / length, z / length]
}

/// Points somewhere at least, if it was missing.
fn whole<const COUNT: usize>(mut vector: [f32; COUNT]) -> [f32; COUNT] {
    let length = vector[..3]
        .iter()
        .map(|part| part * part)
        .sum::<f32>()
        .sqrt();
    if (length - 1.0).abs() <= UNEVEN {
        return vector;
    }
    vector[..3].copy_from_slice(&[0.0, 0.0, -1.0]);
    vector
}

/// A direction and what lies across it, in 32 bits.
fn unpack_frame(packed: u32) -> ([f32; 3], [f32; 4]) {
    let part = |shift: u32| ((packed >> shift & 0x3ff) as f32 / 1023.0) * 2.0 - 1.0;
    let (x, y) = (part(12), part(22));
    let z = 1.0 - x.abs() - y.abs();
    let over = (-z).clamp(0.0, 1.0);
    let back = |value: f32| {
        if value >= 0.0 {
            value - over
        } else {
            value + over
        }
    };
    let normal @ [x, y, z] = normalized([back(x), back(y), z]);
    let sign = if z >= 0.0 { 1.0 } else { -1.0 };
    let depth = 1.0 / (sign + z);
    let [a, b, c] = [
        -sign * (x * x) * depth + 1.0,
        -sign * (x * y * depth),
        -sign * x,
    ];
    let cross = [y * c - z * b, z * a - x * c, x * b - y * a];
    let (sin, cos) = ((packed >> 1 & 0x7ff) as f32 / 2047.0 * TAU).sin_cos();
    let side = if packed & 1 == 0 { -1.0 } else { 1.0 };
    (
        normal,
        [
            a * cos + cross[0] * sin,
            b * cos + cross[1] * sin,
            c * cos + cross[2] * sin,
            side,
        ],
    )
}

/// The older way, in two bytes.
fn unpack_normal(x: f32, y: f32) -> [f32; 3] {
    let split = |value: f32, middle: f32| {
        let value = value - middle;
        if value < 0.0 {
            (-value - 1.0, -1.0)
        } else {
            (value, 1.0)
        }
    };
    let ((x, up), (y, _)) = (split(x, 128.0), split(y, 128.0));
    let ((x, right), (y, front)) = (split(x, 64.0), split(y, 64.0));
    let (x, y) = (x / 63.0, y / 63.0);
    let [x, y, z] = normalized([x, y, 1.0 - x - y]);
    [x * right, y * front, z * up]
}
