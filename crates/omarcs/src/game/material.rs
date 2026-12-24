//! What a surface looks like: a shader and its settings.

use std::collections::BTreeMap;

use anyhow::Result;
use serde::Serialize;

use super::kv3::Kv;
use super::resource::Resource;

/// Shaders that draw on top of another surface.
const OVERLAYS: [&str; 1] = ["csgo_static_overlay"];
/// Holds wind instead of a colour in its vertices.
const SWAYS: &str = "csgo_foliage";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Param {
    Int(i64),
    Float(f32),
    Vector([f32; 4]),
}

#[derive(Debug, Serialize)]
pub struct Material {
    pub name: String,
    pub shader: String,
    pub params: BTreeMap<String, Param>,
    pub textures: BTreeMap<String, String>,
    /// Never seen in the game.
    #[serde(skip)]
    pub tool: bool,
    /// Names of the vertex shader's inputs by what they are fed with.
    #[serde(skip)]
    inputs: Vec<(String, usize, String)>,
}

fn named<'a>(data: &'a Kv, list: &str, value: &'a str) -> impl Iterator<Item = (String, &'a Kv)> {
    data.get(list)
        .list()
        .iter()
        .map(move |entry| (entry.get("m_name").text().to_owned(), entry.get(value)))
        .collect::<Vec<_>>()
        .into_iter()
}

impl Material {
    pub fn read(file: &Resource) -> Result<Self> {
        let data = file.values(b"DATA")?;
        let ints = named(&data, "m_intParams", "m_nValue")
            .filter_map(|(name, value)| Some((name, Param::Int(value.int()?))));
        let floats = named(&data, "m_floatParams", "m_flValue")
            .filter_map(|(name, value)| Some((name, Param::Float(value.float()? as f32))));
        let vectors = named(&data, "m_vectorParams", "m_value")
            .filter_map(|(name, value)| Some((name, Param::Vector(value.floats()?))));
        let name = data.get("m_materialName").text().to_owned();
        let inputs = if file.named(b"INSG").is_some() {
            let elements = file.values(b"INSG")?;
            let elements = elements.get("m_elems").list().iter();
            elements
                .map(|element| {
                    (
                        element.get("m_pD3DSemanticName").text().to_uppercase(),
                        element.get("m_nD3DSemanticIndex").index().unwrap_or(0),
                        element.get("m_pName").text().to_owned(),
                    )
                })
                .collect()
        } else {
            Vec::new()
        };
        Ok(Self {
            tool: name.contains("/tools/")
                || named(&data, "m_intAttributes", "m_nValue")
                    .any(|(name, _)| name == "tools.toolsmaterial"),
            shader: data.get("m_shaderName").text().replacen(".vfx", "", 1),
            params: ints.chain(floats).chain(vectors).collect(),
            textures: named(&data, "m_textureParams", "m_pValue")
                .map(|(name, value)| (name, value.text().to_owned()))
                .collect(),
            name,
            inputs,
        })
    }

    pub fn float(&self, name: &str) -> Option<f32> {
        match self.params.get(name) {
            Some(Param::Float(value)) => Some(*value),
            _ => None,
        }
    }

    pub fn vector(&self, name: &str) -> Option<[f32; 4]> {
        match self.params.get(name) {
            Some(Param::Vector(value)) => Some(*value),
            _ => None,
        }
    }

    /// Whether it lies on another surface and would flicker with it.
    pub fn overlays(&self) -> bool {
        OVERLAYS.contains(&self.shader.as_str())
            || ["F_OVERLAY", "F_DEPTHBIAS", "F_DEPTH_BIAS"]
                .iter()
                .any(|name| self.params.get(*name) == Some(&Param::Int(1)))
    }

    pub fn sways(&self) -> bool {
        self.shader == SWAYS
    }

    /// Whether these texture coordinates find the baked light.
    pub fn lit_by(&self, index: usize) -> bool {
        self.inputs.iter().any(|(semantic, place, name)| {
            semantic == "TEXCOORD"
                && *place == index
                && (name == "vLightmapUV" || name == "vLightmapUVW")
        })
    }
}
