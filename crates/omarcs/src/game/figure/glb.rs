//! Writes glTF, the kind of model browsers read, as one file.

use serde_json::{Value, json};

use super::place::Place;

#[derive(Default)]
pub struct Glb {
    data: Vec<u8>,
    views: Vec<Value>,
    lists: Vec<Value>,
    nodes: Vec<Value>,
    top: Vec<usize>,
    meshes: Vec<Value>,
    materials: Vec<Value>,
    skins: Vec<Value>,
    animations: Vec<Value>,
}

/// What a list is made of: numbers of one kind, so many at a time.
pub trait Number: Copy {
    const CODE: u32;
    /// Stands for something between 0 and 1.
    const PART: bool = false;
    fn write(self, data: &mut Vec<u8>);
}

impl Number for f32 {
    const CODE: u32 = 5126;
    fn write(self, data: &mut Vec<u8>) {
        data.extend(self.to_le_bytes());
    }
}

impl Number for u32 {
    const CODE: u32 = 5125;
    fn write(self, data: &mut Vec<u8>) {
        data.extend(self.to_le_bytes());
    }
}

impl Number for u16 {
    const CODE: u32 = 5123;
    fn write(self, data: &mut Vec<u8>) {
        data.extend(self.to_le_bytes());
    }
}

impl Number for u8 {
    const CODE: u32 = 5121;
    const PART: bool = true;
    fn write(self, data: &mut Vec<u8>) {
        data.push(self);
    }
}

fn add(list: &mut Vec<Value>, value: Value) -> usize {
    list.push(value);
    list.len() - 1
}

impl Glb {
    /// Adds a list of numbers and gives its place.
    pub fn list<N: Number, const EACH: usize>(&mut self, items: &[[N; EACH]]) -> usize {
        let start = self.data.len();
        for number in items.iter().flatten() {
            number.write(&mut self.data);
        }
        let length = self.data.len() - start;
        self.data.resize(self.data.len().next_multiple_of(4), 0);
        let view = add(
            &mut self.views,
            json!({ "buffer": 0, "byteOffset": start, "byteLength": length }),
        );
        let kind = match EACH {
            1 => "SCALAR",
            2 => "VEC2",
            3 => "VEC3",
            4 => "VEC4",
            _ => "MAT4",
        };
        let list = json!({
            "bufferView": view, "componentType": N::CODE, "count": items.len(), "type": kind, "normalized": N::PART,
        });
        add(&mut self.lists, list)
    }

    /// Adds a list of numbers that also says how far they reach.
    pub fn measured<const EACH: usize>(&mut self, items: &[[f32; EACH]]) -> usize {
        let list = self.list(items);
        let reach = |pick: fn(f32, f32) -> f32| -> Vec<f32> {
            let first = items.first().copied().unwrap_or([0.0; EACH]);
            let all = items.iter().fold(first, |reach, item| {
                std::array::from_fn(|part| pick(reach[part], item[part]))
            });
            all.to_vec()
        };
        self.lists[list]["min"] = json!(reach(f32::min));
        self.lists[list]["max"] = json!(reach(f32::max));
        list
    }

    /// Adds something by its name, on another or on its own.
    pub fn node(&mut self, name: &str, parent: Option<usize>, place: Place) -> usize {
        let node = add(
            &mut self.nodes,
            json!({ "name": name, "translation": place.at, "rotation": place.turn }),
        );
        match parent {
            Some(parent) => match self.nodes[parent]["children"].as_array_mut() {
                Some(children) => children.push(json!(node)),
                None => self.nodes[parent]["children"] = json!([node]),
            },
            None => self.top.push(node),
        }
        node
    }

    pub fn dress(&mut self, node: usize, name: &str, pieces: Vec<Value>, skin: Option<usize>) {
        let mesh = add(
            &mut self.meshes,
            json!({ "name": name, "primitives": pieces }),
        );
        self.nodes[node]["mesh"] = json!(mesh);
        if let Some(skin) = skin {
            self.nodes[node]["skin"] = json!(skin);
        }
    }

    pub fn material(&mut self, material: Value) -> usize {
        add(&mut self.materials, material)
    }

    pub fn skin(&mut self, bones: &[usize], back: &[[f32; 16]]) -> usize {
        let back = self.list(back);
        add(
            &mut self.skins,
            json!({ "joints": bones, "inverseBindMatrices": back }),
        )
    }

    pub fn animation(&mut self, animation: Value) {
        self.animations.push(animation);
    }

    pub fn finish(self) -> Vec<u8> {
        let mut whole = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": self.top }],
            "buffers": [{ "byteLength": self.data.len() }],
        });
        // Empty lists are not allowed.
        for (name, list) in [
            ("bufferViews", self.views),
            ("accessors", self.lists),
            ("nodes", self.nodes),
            ("meshes", self.meshes),
            ("materials", self.materials),
            ("skins", self.skins),
            ("animations", self.animations),
        ] {
            if !list.is_empty() {
                whole[name] = Value::Array(list);
            }
        }
        let mut text = whole.to_string().into_bytes();
        text.resize(text.len().next_multiple_of(4), b' ');
        let length = 12 + 8 + text.len() + 8 + self.data.len();
        let mut file = Vec::with_capacity(length);
        file.extend(b"glTF");
        for number in [2, length as u32, text.len() as u32] {
            file.extend(number.to_le_bytes());
        }
        file.extend(b"JSON");
        file.extend(text);
        file.extend((self.data.len() as u32).to_le_bytes());
        file.extend(b"BIN\0");
        file.extend(self.data);
        file
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_as_long_as_it_says() {
        let mut glb = Glb::default();
        let parent = glb.node("arm", None, Place::HOME);
        glb.node("hand", Some(parent), Place::HOME);
        glb.list(&[[1_u8, 2, 3, 4], [5, 6, 7, 8]]);
        glb.measured(&[[1.0, -2.0], [-3.0, 4.0]]);
        let file = glb.finish();
        let word = |at: usize| u32::from_le_bytes(file[at..at + 4].try_into().unwrap()) as usize;
        assert_eq!(word(8), file.len());
        let text = &file[20..20 + word(12)];
        let json = serde_json::from_slice::<Value>(text).unwrap();
        assert_eq!(json["nodes"][0]["children"], json!([1]));
        assert_eq!(json["scenes"][0]["nodes"], json!([0]));
        assert_eq!(json["accessors"][1]["min"], json!([-3.0, -2.0]));
        assert_eq!(word(20 + word(12)), 24);
    }
}
