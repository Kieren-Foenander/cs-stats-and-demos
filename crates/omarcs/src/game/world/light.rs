//! Lighting, sky, fog and exposure as the level designers set them.

use std::cell::RefCell;
use std::rc::Rc;

use ahash::HashMap;
use anyhow::Result;
use base64::Engine;
use serde::Serialize;

use super::super::files::Files;
use super::super::kv3::Kv;
use super::entities::Entity;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lighting {
    #[serde(skip_serializing_if = "Option::is_none")]
    sun: Option<Sun>,
    sky: Option<Sky>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gradient_fog: Option<GradientFog>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cubemap_fog: Option<CubemapFog>,
    exposure: [f32; 2],
    grade: Option<Grade>,
    cubemaps: Vec<Cubemap>,
    pub probes: Vec<Probe>,
    #[serde(skip)]
    near: RefCell<HashMap<[i32; 3], Near>>,
}

/// The reflection and light probes that reach into one block of the map.
#[derive(Clone, Default)]
struct Near(Rc<[u16]>, Rc<[u16]>);

/// How large such a block is, in inches.
const BLOCK: f64 = 128.0;

#[derive(Serialize)]
struct Sun {
    color: [f32; 3],
    brightness: f32,
    angles: [f32; 3],
    channel: i64,
}

#[derive(Serialize)]
struct Sky {
    #[serde(skip_serializing_if = "Option::is_none")]
    texture: Option<String>,
    yaw: f32,
    tint: [f32; 3],
    brightness: f32,
}

#[derive(Serialize)]
struct GradientFog {
    color: [f32; 3],
    strength: f32,
    opacity: f32,
    start: f32,
    end: f32,
    falloff: f32,
    height: Option<[f32; 3]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CubemapFog {
    sky: Option<Sky>,
    start: f32,
    end: f32,
    falloff: f32,
    lod_bias: f32,
    opacity: f32,
    height: Option<[f32; 3]>,
}

/// Tone curve and colour table.
#[derive(Serialize)]
struct Grade {
    curve: Option<[f32; 8]>,
    bloom: f32,
    table: Option<Table>,
}

#[derive(Serialize)]
struct Table {
    size: i64,
    data: String,
}

/// A box that light was worked out for.
#[derive(Serialize)]
pub struct Volume {
    pub origin: [f32; 3],
    pub yaw: f64,
    pub low: [f32; 3],
    pub high: [f32; 3],
    level: f32,
    size: f64,
    /// The sine and cosine of `yaw`, for it is asked about every triangle.
    #[serde(skip)]
    turn: (f64, f64),
}

#[derive(Serialize)]
struct Cubemap {
    #[serde(flatten)]
    volume: Volume,
    layer: i64,
}

#[derive(Serialize)]
pub struct Probe {
    #[serde(flatten)]
    pub volume: Volume,
    count: [i64; 3],
    atlas: [i64; 3],
}

impl Volume {
    fn read(entity: &Entity) -> Option<Self> {
        let (low, high) = (
            entity.get("box_mins").floats::<3>()?,
            entity.get("box_maxs").floats::<3>()?,
        );
        let angles = entity.get("angles").floats::<3>().unwrap_or_default();
        let yaw = f64::from(angles[1]).to_radians();
        Some(Self {
            origin: entity.get("origin").floats().unwrap_or_default(),
            yaw,
            turn: yaw.sin_cos(),
            low,
            high,
            level: entity.float("indoor_outdoor_level").unwrap_or(0.0),
            size: (0..3)
                .map(|axis| f64::from(high[axis]) - f64::from(low[axis]))
                .product(),
        })
    }

    /// A point as seen from the box.
    pub fn local(&self, point: [f64; 3]) -> [f64; 3] {
        let [x, y, z] = std::array::from_fn(|axis| point[axis] - f64::from(self.origin[axis]));
        let (sin, cos) = self.turn;
        [x * cos + y * sin, y * cos - x * sin, z]
    }

    /// How far a point is outside, squared.
    fn away(&self, point: [f64; 3]) -> f64 {
        let local = self.local(point);
        let over = |axis: usize| {
            (f64::from(self.low[axis]) - local[axis])
                .max(local[axis] - f64::from(self.high[axis]))
                .max(0.0)
        };
        (0..3).map(|axis| over(axis).powi(2)).sum()
    }
}

/// The innermost box around a point, or else the closest one. Only those of
/// `near` can be around it.
fn around<'a>(volumes: impl Fn(usize) -> Option<&'a Volume>, near: &[u16], point: [f64; 3]) -> i32 {
    let mut best: Option<(u16, &Volume)> = None;
    for index in near {
        let Some(volume) = volumes(usize::from(*index)) else {
            continue;
        };
        let better = best.is_none_or(|(_, best)| {
            volume.level > best.level || (volume.level == best.level && volume.size < best.size)
        });
        if better && volume.away(point) == 0.0 {
            best = Some((*index, volume));
        }
    }
    if let Some((index, _)) = best {
        return i32::from(index);
    }
    let mut nearest = (-1, f64::INFINITY);
    for (index, volume) in (0..).map_while(volumes).enumerate() {
        let away = volume.away(point);
        if away < nearest.1 {
            nearest = (index as i32, away);
        }
    }
    nearest.0
}

/// Asks about many points, most of which are next to each other.
pub struct Asking<'a> {
    lighting: &'a Lighting,
    block: [i32; 3],
    near: Near,
}

impl Asking<'_> {
    /// The reflection and light probes the game placed around a point.
    pub fn surroundings(&mut self, point: [f64; 3]) -> (i32, i32) {
        let block = point.map(|value| (value / BLOCK).floor() as i32);
        if block != self.block {
            self.near = self.lighting.near(block);
            self.block = block;
        }
        let Lighting {
            cubemaps, probes, ..
        } = self.lighting;
        (
            around(
                |index| Some(&cubemaps.get(index)?.volume),
                &self.near.0,
                point,
            ),
            around(
                |index| Some(&probes.get(index)?.volume),
                &self.near.1,
                point,
            ),
        )
    }
}

impl Lighting {
    pub fn asking(&self) -> Asking<'_> {
        Asking {
            lighting: self,
            block: [i32::MIN; 3],
            near: Near::default(),
        }
    }

    fn near(&self, block: [i32; 3]) -> Near {
        let cubemap = |index: usize| self.cubemaps.get(index).map(|cubemap| &cubemap.volume);
        let probe = |index: usize| self.probes.get(index).map(|probe| &probe.volume);
        let mut known = self.near.borrow_mut();
        let near = known.entry(block).or_insert_with(|| {
            let middle = block.map(|value| (f64::from(value) + 0.5) * BLOCK);
            // Half the way across a block, corner to corner, and a little more.
            let reach = (BLOCK / 2.0 * 1.8).powi(2);
            let close = |volume: &Volume| volume.away(middle) <= reach;
            let numbered = |found: &mut dyn Iterator<Item = &Volume>| {
                let found = found.enumerate().filter(|(_, volume)| close(volume));
                found.map(|(index, _)| index as u16).collect()
            };
            Near(
                numbered(&mut (0..).map_while(cubemap)),
                numbered(&mut (0..).map_while(probe)),
            )
        });
        near.clone()
    }
}

pub fn read(files: &Files, entities: &[Entity], distant: &[Entity]) -> Result<Lighting> {
    let enabled = |entity: &&Entity| !entity.get("StartDisabled").yes();
    let all = |name: &'static str| {
        let these = entities.iter().filter(enabled);
        these.filter(move |entity| entity.is(name))
    };
    // The sky you see belongs to the distant scenery; the map's own only lights it.
    let mut skies = distant.iter().filter(enabled);
    let sky = skies
        .find(|entity| entity.is("env_sky"))
        .or_else(|| all("env_sky").next());
    let fog = all("env_cubemap_fog").next();
    let haze = fog.and_then(|fog| {
        if fog.get("cubemapfogsource").int() == Some(2) {
            return Some((fog, "cubemapfogskymaterial"));
        }
        let named = entities.iter().chain(distant).find(|entity| {
            entity.is("env_sky") && entity.text("targetname") == fog.text("cubemapfogskyentity")
        });
        Some((named.or(sky)?, "skyname"))
    });
    let mut post = all("post_processing_volume").collect::<Vec<_>>();
    post.sort_by_key(|entity| !entity.get("master").yes());
    let post = post.first();
    let combined = || all("env_combined_light_probe_volume");
    let cubemaps = combined()
        .chain(all("env_cubemap_box"))
        .chain(all("env_cubemap"))
        .filter_map(|entity| {
            Some(Cubemap {
                volume: Volume::read(entity)?,
                layer: entity.get("array_index").int()?,
            })
        });
    let probes = combined()
        .chain(all("env_light_probe_volume"))
        .filter_map(|entity| {
            let numbers = |name: &str| {
                ["x", "y", "z"].map(|axis| {
                    let value = entity.get(&format!("{name}_{axis}"));
                    value
                        .int()
                        .or_else(|| {
                            let axis = axis.to_uppercase();
                            entity.get(&format!("{name}_{axis}")).int()
                        })
                        .unwrap_or(0)
                })
            };
            let count = numbers("light_probe_size");
            (count[0] > 0).then_some(())?;
            Some(Probe {
                volume: Volume::read(entity)?,
                count,
                atlas: numbers("light_probe_atlas"),
            })
        });
    let when = |entity: &Entity, asked: &str, names: [&str; 3]| {
        entity
            .get(asked)
            .yes()
            .then(|| names.map(|name| entity.float(name).unwrap_or(0.0)))
    };
    Ok(Lighting {
        sun: all("light_environment").next().map(|sun| Sun {
            color: sun.color("color").unwrap_or([1.0; 3]),
            brightness: sun.float("brightness").unwrap_or(1.0)
                * sun.float("brightnessscale").unwrap_or(1.0),
            angles: sun.get("angles").floats().unwrap_or_default(),
            channel: sun.get("bakedshadowindex").int().unwrap_or(0),
        }),
        sky: sky
            .map(|entity| read_sky(files, entity, "skyname"))
            .transpose()?
            .flatten(),
        gradient_fog: all("env_gradient_fog").next().map(|fog| {
            let or = |name, otherwise| fog.float(name).unwrap_or(otherwise);
            GradientFog {
                color: fog.color("fogcolor").unwrap_or([1.0; 3]),
                strength: or("fogstrength", 1.0),
                opacity: or("fogmaxopacity", 1.0),
                start: or("fogstart", 0.0),
                end: or("fogend", 0.0),
                falloff: or("fogfalloffexponent", 1.0),
                height: when(
                    fog,
                    "heightfog",
                    ["fogstartheight", "fogendheight", "fogverticalexponent"],
                ),
            }
        }),
        cubemap_fog: fog
            .map(|fog| {
                let or = |name, otherwise| fog.float(name).unwrap_or(otherwise);
                anyhow::Ok(CubemapFog {
                    sky: haze
                        .map(|(entity, material)| read_sky(files, entity, material))
                        .transpose()?
                        .flatten(),
                    start: or("cubemapfogstartdistance", 0.0),
                    end: or("cubemapfogenddistance", 0.0),
                    falloff: or("cubemapfogfalloffexponent", 1.0),
                    lod_bias: or("cubemapfoglodbiase", 0.0),
                    opacity: or("cubemapfogmaxopacity", 1.0),
                    height: when(
                        fog,
                        "cubemapheightfog",
                        [
                            "cubemapfogheightstart",
                            "cubemapfogheightend",
                            "cubemapfogheightexponent",
                        ],
                    ),
                })
            })
            .transpose()?,
        exposure: post
            .filter(|post| post.get("enableexposure").yes())
            .map_or([1.0; 2], |post| {
                ["minexposure", "maxexposure"].map(|name| post.float(name).unwrap_or(1.0))
            }),
        grade: post
            .map(|post| read_grade(files, post.text("postprocessing")))
            .transpose()?
            .flatten(),
        cubemaps: cubemaps.collect(),
        probes: probes.collect(),
        near: RefCell::default(),
    })
}

fn read_sky(files: &Files, entity: &Entity, material: &str) -> Result<Option<Sky>> {
    let Some(material) = files.material(entity.text(material))? else {
        return Ok(None);
    };
    let bias = ["g_flBrightnessExposureBias", "g_flRenderOnlyExposureBias"]
        .iter()
        .filter_map(|name| material.float(name))
        .sum::<f32>();
    let angles = entity.get("angles").floats::<3>().unwrap_or_default();
    Ok(Some(Sky {
        texture: material.textures.get("g_tSkyTexture").cloned(),
        yaw: angles[1],
        tint: entity
            .color("tint_color")
            .unwrap_or([1.0; 3])
            .map(to_linear),
        brightness: entity.float("brightnessscale").unwrap_or(1.0) * bias.exp2(),
    }))
}

fn read_grade(files: &Files, name: &str) -> Result<Option<Grade>> {
    let Some(file) = files.find(name)? else {
        return Ok(None);
    };
    let data = file.values(b"DATA")?;
    let float = |name: &str| {
        data.find(name)
            .and_then(Kv::float)
            .map(|value| value as f32)
    };
    let curve = [
        "ExposureBias",
        "ShoulderStrength",
        "LinearStrength",
        "LinearAngle",
        "ToeStrength",
        "ToeNum",
        "ToeDenom",
        "WhitePoint",
    ]
    .map(|name| float(&format!("m_fl{name}")));
    let table = data.find("m_colorCorrectionVolumeData").map(Kv::blob);
    let size = data.find("m_nColorCorrectionVolumeDim").and_then(Kv::int);
    Ok(Some(Grade {
        curve: curve
            .iter()
            .all(Option::is_some)
            .then(|| curve.map(Option::unwrap_or_default)),
        bloom: float("m_flScreenBloomStrength").unwrap_or(0.0),
        table: table.filter(|table| !table.is_empty()).map(|table| Table {
            size: size.filter(|size| *size > 0).unwrap_or(32),
            data: base64::engine::general_purpose::STANDARD.encode(table),
        }),
    }))
}

pub fn to_linear(value: f32) -> f32 {
    if value <= 0.04045 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

pub fn to_gamma(value: f32) -> f32 {
    if value <= 0.003_130_8 {
        value * 12.92
    } else {
        1.055 * value.powf(1.0 / 2.4) - 0.055
    }
}
