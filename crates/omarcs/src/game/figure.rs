//! Players, what they hold and how they move, as models a browser can load.
//!
//! Follows how ValveResourceFormat (MIT) puts them together, see
//! web/src/cs2/LICENSE.ValveResourceFormat.

mod clip;
mod glb;
mod place;
mod skeleton;

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use self::clip::Clip;
use self::glb::Glb;
use self::place::{METRES, Place, UPRIGHT, turned, undone};
use self::skeleton::Skeleton;
use super::archive::Archive;
use super::files::Files;
use super::material::{Material, Param};
use super::model::{Draw, Mesh, Model};

/// What the game calls things. `guns` holds what a gun's model is called, then
/// the folder and ending of its first-person clips, and of its third-person
/// ones where those are named differently.
#[derive(Deserialize)]
struct Names {
    players: BTreeMap<String, String>,
    guns: BTreeMap<String, Vec<String>>,
    /// Small parts that go on a gun.
    parts: BTreeMap<String, String>,
    /// Whose third-person shot is not named like the rest.
    kicks: BTreeMap<String, String>,
}

/// The website's own tools read the same list.
static NAMES: LazyLock<Names> =
    LazyLock::new(|| serde_json::from_str(include_str!("guns.json")).expect("a list of guns"));

const STANCES: [&str; 2] = ["idle", "idle_crouch"];
const STEPS: [&str; 13] = [
    "run_n",
    "run_s",
    "run_e",
    "run_w",
    "walk_n",
    "walk_s",
    "walk_e",
    "walk_w",
    "crouch_n",
    "crouch_s",
    "crouch_e",
    "crouch_w",
    "jump_stand",
];
const HOLDS: [&str; 6] = [
    "idle",
    "idle1",
    "shoot1",
    "shoot_right1",
    "light_miss1",
    "draw",
];
const THROWS: [&str; 2] = ["throw_overhand", "throw_underhand"];
const DEFUSES: [&str; 2] = ["defuse_loop_rifle", "defuse_crouch_loop_rifle"];

/// Moves the whole body, but where it is comes from the Demo.
const FEET: &str = "root_motion";

struct Gun<'a> {
    name: &'a str,
    kind: &'a str,
    view: [&'a str; 2],
    world: [&'a str; 2],
}

impl<'a> Gun<'a> {
    fn find(name: &'a str) -> Result<Self> {
        let given = NAMES.guns.get(name);
        let mut given = given
            .with_context(|| format!("no gun is called {name}"))?
            .iter()
            .map(String::as_str);
        let kind = given.next().context("a gun without a kind")?;
        let folder = given.next().context("a gun without clips")?;
        let ending = given
            .next()
            .or_else(|| folder.rsplit('_').next())
            .unwrap_or(folder);
        let view = [folder, ending];
        let world = [
            given.next().unwrap_or(folder),
            given.next().unwrap_or(ending),
        ];
        Ok(Self {
            name,
            kind,
            view,
            world,
        })
    }

    fn model(&self) -> String {
        let Self { name, kind, .. } = self;
        if kind.contains('/') {
            format!("weapons/models/{kind}.vmdl")
        } else {
            format!("weapons/models/{name}/weapon_{kind}_{name}.vmdl")
        }
    }

    /// Only the T side's animations include the bomb.
    fn holder(&self) -> &'static str {
        if self.name == "c4" { "t" } else { "ct" }
    }

    fn seen(&self, step: &str) -> String {
        let [folder, ending] = self.view;
        format!("viewmodel/{folder}/{step}_{ending}")
    }

    fn shown(&self, step: &str) -> String {
        let [folder, ending] = self.world;
        format!("world/{folder}/{step}_{ending}")
    }

    /// What people do with it other than hold and shoot it, and clips that
    /// only add a difference to those of all guns of its kind.
    fn moves(&self) -> (Vec<String>, Vec<String>) {
        if self.kind.starts_with("c4") {
            let folder = self.world[0];
            let planting =
                ["planting", "planting_crouch"].map(|step| format!("world/{folder}/{step}"));
            return (
                [vec![self.seen("plant")], planting.into()].concat(),
                Vec::new(),
            );
        }
        if self.kind.starts_with("grenade") {
            let seen = ["pullpin"].into_iter().chain(THROWS);
            let shown = THROWS.map(|step| format!("world/grenade/_default_grenade/{step}_grenade"));
            return (
                seen.map(|step| self.seen(step)).chain(shown).collect(),
                Vec::new(),
            );
        }
        // One of them is spelled with two underscores in the game.
        let shown = ["reload", "reload_crouch", "reload__crouch"].map(|step| self.shown(step));
        let [folder, ending] = self.world;
        let ending = NAMES
            .kicks
            .get(self.name)
            .map_or(ending, |ending| ending.as_str());
        (
            [vec![self.seen("reload")], shown.into()].concat(),
            vec![format!("world/{folder}/shoot_{ending}")],
        )
    }
}

fn player(side: &str) -> Result<String> {
    let name = NAMES.players.get(side);
    let name = name.with_context(|| format!("there is no side {side}"))?;
    Ok(format!("agents/models/{name}/{name}.vmdl"))
}

/// The last part of a path, without its ending.
fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split('.').next().unwrap_or(name)
}

/// Finds a model that is only known by its file's name.
fn named(own: &Archive, folder: &str, name: &str) -> Result<String> {
    let found = own.names().find(|path| {
        path.starts_with(folder)
            && path.ends_with(".vmdl_c")
            && stem(path) == name
            && (!path.contains("/shared/") || path.contains("/arms/glove_"))
    });
    let found = found.with_context(|| format!("CS2 has no model {name}"))?;
    Ok(found.trim_end_matches("_c").to_owned())
}

/// Makes a model by the name the website has for it.
pub fn read(own: &Archive, files: &Files, name: &str) -> Result<Vec<u8>> {
    let (kind, rest) = name.split_once('-').unwrap_or((name, ""));
    let mut figure = Figure::new(files);
    match kind {
        "player" => {
            let clips = ["rifle", "pistol", "knife"].into_iter().flat_map(|kind| {
                let steps = STANCES.into_iter().chain(STEPS);
                steps.map(move |step| format!("world/{kind}/_default_{kind}/{step}_{kind}"))
            });
            figure.moves(&player(rest)?, false, clips.collect(), &[])?;
        }
        "defuse" => {
            let clips = DEFUSES.map(|step| format!("world/shared/defuse/{step}"));
            figure.moves(&player("ct")?, false, clips.into(), &[])?;
        }
        "fall" => figure.falls("world/shared/death_chest_a")?,
        "hold" => {
            let gun = Gun::find(rest)?;
            // How the arms hold it in first person, and how that differs from
            // its kind in third.
            let clips = HOLDS.map(|step| gun.seen(step));
            let differences = STANCES.map(|step| gun.shown(step));
            figure.moves(&player(gun.holder())?, true, clips.into(), &differences)?;
        }
        "move" => {
            let gun = Gun::find(rest)?;
            let (clips, differences) = gun.moves();
            figure.moves(&player(gun.holder())?, true, clips, &differences)?;
        }
        "weapon" => {
            let gun = Gun::find(rest)?;
            figure.shape(&gun.model(), |mesh| mesh.contains("body"))?;
        }
        "part" => {
            let part = NAMES.parts.get(rest);
            let part = part.with_context(|| format!("no part is called {rest}"))?;
            figure.shape(&format!("{part}.vmdl"), |_| true)?;
        }
        "charm" => figure.shape(&named(own, "weapons/keychains/", rest)?, |_| true)?,
        "agent" => figure.shape(&named(own, "agents/models/", rest)?, worn)?,
        _ if name.starts_with("glove_") => {
            figure.shape(&named(own, "agents/models/", name)?, worn)?;
        }
        _ => bail!("nothing is called {name}"),
    }
    Ok(figure.glb.finish())
}

fn worn(mesh: &str) -> bool {
    ["person", "defusekit", "model"]
        .iter()
        .any(|part| mesh.contains(part))
}

struct Figure<'a> {
    files: &'a Files,
    glb: Glb,
    skeletons: HashMap<String, Skeleton>,
    materials: HashMap<String, Option<usize>>,
}

/// A skeleton that is in the file already.
struct Placed {
    skeleton: Skeleton,
    nodes: Vec<usize>,
}

impl<'a> Figure<'a> {
    fn new(files: &'a Files) -> Self {
        Self {
            files,
            glb: Glb::default(),
            skeletons: HashMap::new(),
            materials: HashMap::new(),
        }
    }

    /// Adds a skeleton under a node called `name`.
    fn place(&mut self, name: &str, skeleton: Skeleton) -> Placed {
        let top = self.glb.node(name, None, Place::HOME);
        let mut nodes = vec![top; skeleton.bones.len()];
        for index in skeleton.order().iter().copied() {
            let bone = &skeleton.bones[index];
            let parent = bone.parent.map_or(top, |parent| nodes[parent]);
            let place = bone.rest.metric(bone.parent.is_none());
            nodes[index] = self.glb.node(&bone.name, Some(parent), place);
        }
        Placed { skeleton, nodes }
    }

    fn clip(&self, path: &str) -> Result<Option<Clip>> {
        let path = format!("animation/anims/{path}.vnmclip");
        let Some(file) = self.files.find(&path)? else {
            return Ok(None);
        };
        let clip = Clip::read(&file.values(b"DATA")?).context(path)?;
        Ok(Some(clip))
    }

    /// The bones a clip is made for.
    fn bones(&self, path: &str) -> Result<Skeleton> {
        let file = self.files.find(path)?;
        let file = file.with_context(|| format!("CS2 has no skeleton {path}"))?;
        Skeleton::of_clips(&file.values(b"DATA")?).with_context(|| path.to_owned())
    }

    /// Clips on the bones of a model, and `differences` to add to them. With
    /// `holding`, also those of what is in its hands.
    fn moves(
        &mut self,
        model: &str,
        holding: bool,
        clips: Vec<String>,
        differences: &[String],
    ) -> Result<()> {
        let file = self.files.find(model)?;
        let file = file.with_context(|| format!("CS2 has no model {model}"))?;
        let skeleton = Skeleton::of_model(&file.values(b"DATA")?)?;
        let body = self.place(stem(model), skeleton);
        let mut held = Vec::<(String, Placed)>::new();
        for path in clips {
            let Some(clip) = self.clip(&path)? else {
                continue;
            };
            if !self.skeletons.contains_key(&clip.skeleton) {
                let bones = self.bones(&clip.skeleton)?;
                self.skeletons.insert(clip.skeleton.clone(), bones);
            }
            let source = &self.skeletons[&clip.skeleton];
            let mut channels = Channels::default();
            channels.follow(&mut self.glb, &body, source, &clip)?;
            if holding {
                self.held(&mut held, &mut channels, &clip)?;
            }
            channels.finish(&mut self.glb, &path);
        }
        for path in differences {
            let Some(clip) = self.clip(path)? else {
                continue;
            };
            // Bones the body lacks have nothing to add to, and its feet stay
            // where they are.
            let source = self.bones(&clip.skeleton)?;
            let nodes = source.matched(&body.skeleton);
            let mut channels = Channels::default();
            let poses = poses(&clip, &source)?;
            for (index, node) in nodes.iter().enumerate() {
                let name = &source.bones[index].name;
                if let Some(node) = node.filter(|_| name != FEET) {
                    channels.bone(&mut self.glb, &clip, body.nodes[node], name, |frame| {
                        poses[frame][index]
                    });
                }
            }
            self.held(&mut held, &mut channels, &clip)?;
            channels.finish(&mut self.glb, path);
        }
        Ok(())
    }

    /// Adds how what is in the hands moves during a clip.
    fn held(
        &mut self,
        held: &mut Vec<(String, Placed)>,
        channels: &mut Channels,
        clip: &Clip,
    ) -> Result<()> {
        for other in &clip.others {
            let known = held.iter().position(|(name, _)| *name == other.skeleton);
            let place = match known {
                Some(place) => place,
                None => {
                    let bones = self.bones(&other.skeleton)?;
                    let placed = self.place(stem(&other.skeleton), bones);
                    held.push((other.skeleton.clone(), placed));
                    held.len() - 1
                }
            };
            channels.play(&mut self.glb, &held[place].1, other)?;
        }
        Ok(())
    }

    /// A clip on nothing but its own bones.
    fn falls(&mut self, path: &str) -> Result<()> {
        let clip = self.clip(path)?;
        let clip = clip.with_context(|| format!("CS2 has no clip {path}"))?;
        let bones = self.bones(&clip.skeleton)?;
        let placed = self.place(stem(&clip.skeleton), bones);
        let mut channels = Channels::default();
        channels.play(&mut self.glb, &placed, &clip)?;
        channels.finish(&mut self.glb, path);
        Ok(())
    }

    /// The meshes of a model that `keep` wants by their names.
    fn shape(&mut self, path: &str, keep: impl Fn(&str) -> bool) -> Result<()> {
        let file = self.files.find(path)?;
        let file = file.with_context(|| format!("CS2 has no model {path}"))?;
        let model = Model::read(self.files, &file)?;
        let data = file.values(b"DATA")?;
        let name = stem(path);
        let skeleton = Skeleton::of_model(&data)?;
        let body = (!skeleton.bones.is_empty()).then(|| self.place(name, skeleton));
        for mesh in &model.meshes {
            let called = if mesh.name.contains('/') {
                stem(&mesh.name).to_owned()
            } else {
                format!("{name}.{}", mesh.name)
            };
            if !keep(&called) {
                continue;
            }
            let bones = Model::remap(&data, mesh);
            let bones = bones.filter(|_| model.moves(mesh));
            let mut pieces = Vec::new();
            for draw in &mesh.draws {
                let Some(material) = self.material(&draw.material)? else {
                    continue;
                };
                let mut piece = piece(&mut self.glb, mesh, draw, bones.as_deref())?;
                piece["material"] = json!(material);
                pieces.push(piece);
            }
            if pieces.is_empty() {
                continue;
            }
            let skin = match (&body, &bones) {
                (Some(body), Some(bones)) => Some(skin(&mut self.glb, body, mesh, bones)),
                _ => None,
            };
            let node = self.glb.node(&called, None, Place::HOME);
            self.glb.dress(node, &called, pieces, skin);
        }
        Ok(())
    }

    /// Notes what a material is made of, or nothing if it is never seen.
    fn material(&mut self, name: &str) -> Result<Option<usize>> {
        if let Some(known) = self.materials.get(name) {
            return Ok(*known);
        }
        let material = self.files.material(name)?;
        let made = material
            .filter(|material| !material.tool)
            .map(|material| self.glb.material(described(&material)));
        self.materials.insert(name.to_owned(), made);
        Ok(made)
    }
}

/// The way the exporter used to note it, which the website reads.
fn described(material: &Material) -> Value {
    let mut kinds = [Map::new(), Map::new(), Map::new()];
    for (name, value) in &material.params {
        let kind = match value {
            Param::Int(_) => 0,
            Param::Float(_) => 1,
            Param::Vector(_) => 2,
        };
        kinds[kind].insert(name.clone(), json!(value));
    }
    let [ints, floats, vectors] = kinds;
    json!({
        "name": stem(&material.name),
        "extras": { "vmat": {
            "Name": material.name, "ShaderName": format!("{}.vfx", material.shader),
            "IntParams": ints, "FloatParams": floats, "VectorParams": vectors, "TextureParams": material.textures,
        } },
    })
}

/// How meshes hang on the bones of a body: where each was when they were made.
fn skin(glb: &mut Glb, body: &Placed, mesh: &Mesh, bones: &[usize]) -> usize {
    let skeleton = &body.skeleton;
    let rest = skeleton.stand(&skeleton.rest());
    let mut back = rest
        .into_iter()
        .map(|place| {
            // From where it is back to where everything starts.
            let place = Place::HOME.seen_from(place);
            let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
                .map(|axis| turned(place.turn, axis).map(|part| part * place.size));
            let row = |row: usize| [axes[0][row], axes[1][row], axes[2][row], place.at[row]];
            [row(0), row(1), row(2)]
        })
        .collect::<Vec<_>>();
    if mesh.binds.len() == bones.len() {
        for (bone, bind) in bones.iter().zip(&mesh.binds) {
            if let Some(back) = back.get_mut(*bone) {
                *back = *bind;
            }
        }
    }
    let back = back.iter().map(metric).collect::<Vec<_>>();
    glb.skin(&body.nodes, &back)
}

/// The same for vertices as the browser counts, by columns.
fn metric(back: &[[f32; 4]; 3]) -> [f32; 16] {
    let upright = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        .map(|axis| turned(undone(UPRIGHT), axis));
    let mut whole = [0.0; 16];
    for (column, axis) in upright.iter().enumerate() {
        for (row, parts) in back.iter().enumerate() {
            whole[column * 4 + row] = (0..3).map(|part| parts[part] * axis[part]).sum();
        }
    }
    for (row, parts) in back.iter().enumerate() {
        whole[12 + row] = parts[3] * METRES;
    }
    whole[15] = 1.0;
    whole
}

/// One piece of a mesh, with only the vertices it uses.
fn piece(glb: &mut Glb, mesh: &Mesh, draw: &Draw, bones: Option<&[usize]>) -> Result<Value> {
    let mut places = HashMap::new();
    let mut used = Vec::new();
    let corners = mesh.corners(draw)?.into_iter().map(|corner| {
        [*places.entry(corner).or_insert_with(|| {
            used.push(corner as usize);
            used.len() as u32 - 1
        })]
    });
    let corners = corners.collect::<Vec<[u32; 1]>>();
    let mut lists = Map::new();
    let mut pictures = 0;
    let vertices = draw.vertices.iter();
    for vertices in vertices.filter_map(|list| mesh.vertices.get(*list)) {
        if vertices.count == 0 {
            continue;
        }
        for field in &vertices.fields {
            match field.name.as_str() {
                "POSITION" => {
                    let list = used.iter().map(|vertex| {
                        let at = vertices.get::<3>(field, *vertex);
                        turned(UPRIGHT, at.map(|part| part * METRES))
                    });
                    let list = glb.measured(&list.collect::<Vec<_>>());
                    lists.insert("POSITION".into(), json!(list));
                }
                "NORMAL" => {
                    let frames = used.iter().map(|vertex| vertices.frame(field, *vertex));
                    let (normals, tangents): (Vec<_>, Vec<_>) = frames
                        .map(|(normal, tangent)| (turned(UPRIGHT, normal), tangent.map(upright)))
                        .unzip();
                    lists.insert("NORMAL".into(), json!(glb.list(&normals)));
                    let tangents = tangents.into_iter().collect::<Option<Vec<_>>>();
                    if let Some(tangents) = tangents.filter(|list| !list.is_empty()) {
                        lists.insert("TANGENT".into(), json!(glb.list(&tangents)));
                    }
                }
                "TANGENT" if field.parts() == 4 => {
                    let list = used
                        .iter()
                        .map(|vertex| upright(vertices.whole(field, *vertex)));
                    let list = glb.list(&list.collect::<Vec<_>>());
                    lists.insert("TANGENT".into(), json!(list));
                }
                "TEXCOORD" if field.parts() == 2 => {
                    // Others are not used by any material people wear or hold.
                    if pictures < 2 {
                        let list = used.iter().map(|vertex| vertices.get::<2>(field, *vertex));
                        let list = glb.list(&list.collect::<Vec<_>>());
                        lists.insert(format!("TEXCOORD_{pictures}"), json!(list));
                    }
                    pictures += 1;
                }
                _ => {}
            }
        }
        let pulls = bones.map(|bones| mesh.pulls(vertices, bones, &used));
        if let Some(pulls) = pulls.transpose()?.flatten() {
            for (set, [bones, weights]) in pulls.iter().enumerate() {
                lists.insert(format!("JOINTS_{set}"), json!(glb.list(bones)));
                let weights = weights
                    .iter()
                    .map(|weights| weights.map(|weight| weight as u8));
                let weights = glb.list(&weights.collect::<Vec<_>>());
                lists.insert(format!("WEIGHTS_{set}"), json!(weights));
            }
        }
    }
    Ok(json!({ "attributes": lists, "indices": glb.list(&corners) }))
}

fn upright([x, y, z, side]: [f32; 4]) -> [f32; 4] {
    let [x, y, z] = turned(UPRIGHT, [x, y, z]);
    [x, y, z, side]
}

/// The poses of a clip on its own bones, as the browser counts.
fn poses(clip: &Clip, skeleton: &Skeleton) -> Result<Vec<Vec<Place>>> {
    let rest = if clip.adds {
        vec![Place::HOME; skeleton.bones.len()]
    } else {
        skeleton.rest()
    };
    (0..clip.frames)
        .map(|frame| {
            let pose = clip.pose(frame, rest.clone())?;
            Ok(settled(clip, frame, skeleton, pose))
        })
        .collect()
}

/// Adds how far the body went by itself, and counts as the browser does.
fn settled(clip: &Clip, frame: usize, skeleton: &Skeleton, mut pose: Vec<Place>) -> Vec<Place> {
    let gone = clip.journey.get(frame).or(clip.journey.last());
    for (bone, place) in skeleton.bones.iter().zip(&mut pose) {
        let first = bone.parent.is_none();
        if clip.adds {
            // What turns is added to a bone that stands upright already.
            let turn = place.turn;
            *place = Place {
                turn,
                size: 1.0,
                ..place.metric(first)
            };
            continue;
        }
        if let Some(gone) = gone.filter(|_| first) {
            *place = place.from(*gone);
        }
        *place = place.metric(first);
    }
    pose
}

/// The tracks of one animation.
#[derive(Default)]
struct Channels {
    samplers: Vec<Value>,
    channels: Vec<Value>,
}

impl Channels {
    /// Puts a clip on a body with other bones than it was made for.
    fn follow(
        &mut self,
        glb: &mut Glb,
        body: &Placed,
        source: &Skeleton,
        clip: &Clip,
    ) -> Result<()> {
        let matched = body.skeleton.matched(source);
        let rest = source.rest();
        let own = body.skeleton.rest();
        let mut poses = Vec::with_capacity(clip.frames);
        for frame in 0..clip.frames {
            let mut pose = if clip.adds {
                let change = clip.pose(frame, vec![Place::HOME; rest.len()])?;
                let pose = rest.iter().zip(change);
                pose.map(|(rest, change)| rest.plus(change)).collect()
            } else {
                clip.pose(frame, rest.clone())?
            };
            pose = body.skeleton.follow(&matched, source, &pose);
            if clip.adds {
                for (place, rest) in pose.iter_mut().zip(&own) {
                    *place = place.minus(*rest);
                }
            }
            poses.push(settled(clip, frame, &body.skeleton, pose));
        }
        self.write(glb, body, clip, &poses);
        Ok(())
    }

    /// Puts a clip on the bones it was made for.
    fn play(&mut self, glb: &mut Glb, body: &Placed, clip: &Clip) -> Result<()> {
        let poses = poses(clip, &body.skeleton)?;
        self.write(glb, body, clip, &poses);
        Ok(())
    }

    fn write(&mut self, glb: &mut Glb, body: &Placed, clip: &Clip, poses: &[Vec<Place>]) {
        for (index, bone) in body.skeleton.bones.iter().enumerate() {
            self.bone(glb, clip, body.nodes[index], &bone.name, |frame| {
                poses[frame][index]
            });
        }
    }

    fn bone(
        &mut self,
        glb: &mut Glb,
        clip: &Clip,
        node: usize,
        name: &str,
        place: impl Fn(usize) -> Place,
    ) {
        let turns = (0..clip.frames).map(|frame| place(frame).turn);
        self.channel(glb, clip, node, "rotation", &turns.collect::<Vec<_>>());
        if name != FEET {
            let places = (0..clip.frames).map(|frame| place(frame).at);
            self.channel(glb, clip, node, "translation", &places.collect::<Vec<_>>());
        }
        let sizes = (0..clip.frames).map(|frame| [place(frame).size; 3]);
        let sizes = sizes.collect::<Vec<_>>();
        if !still(&sizes, [1.0; 3]) {
            self.channel(glb, clip, node, "scale", &sizes);
        }
    }

    fn channel<const EACH: usize>(
        &mut self,
        glb: &mut Glb,
        clip: &Clip,
        node: usize,
        what: &str,
        values: &[[f32; EACH]],
    ) {
        let Some((first, last)) = values.first().zip(values.last()) else {
            return;
        };
        let time = |frame| [clip.time(frame)];
        let end = values.len() - 1;
        let (times, values) = if !still(values, *first) {
            let times = (0..values.len()).map(time).collect::<Vec<_>>();
            (glb.measured(&times), glb.list(values))
        } else if self.channels.is_empty() && end > 0 {
            // Something has to say how long it lasts.
            (
                glb.measured(&[time(0), time(end)]),
                glb.list(&[*first, *last]),
            )
        } else {
            (glb.measured(&[time(0)]), glb.list(&[*first]))
        };
        let sampler = self.samplers.len();
        self.samplers
            .push(json!({ "input": times, "output": values }));
        self.channels
            .push(json!({ "sampler": sampler, "target": { "node": node, "path": what } }));
    }

    fn finish(self, glb: &mut Glb, path: &str) {
        let view = path.starts_with("viewmodel/");
        let kind = if view { "view" } else { "world" };
        glb.animation(json!({
            "name": format!("{kind}-{}", stem(path)), "samplers": self.samplers, "channels": self.channels,
        }));
    }
}

/// Whether nothing moves as far as anyone could see.
fn still<const EACH: usize>(values: &[[f32; EACH]], first: [f32; EACH]) -> bool {
    values.iter().all(|value| {
        value
            .iter()
            .zip(first)
            .all(|(part, first)| (part - first).abs() < 1e-5)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guns_know_their_clips() {
        let gun = Gun::find("ak47").unwrap();
        assert_eq!(gun.model(), "weapons/models/ak47/weapon_rif_ak47.vmdl");
        assert_eq!(gun.seen("draw"), "viewmodel/rifle/rifle_ak/draw_ak");
        let gun = Gun::find("usp_silencer").unwrap();
        assert_eq!(gun.shown("idle"), "world/pistol/pistol_usp/idle_usp");
        let gun = Gun::find("awp").unwrap();
        assert_eq!(gun.shown("idle"), "world/rifle/rifle_awp/idle_awp");
        let (_, kicks) = Gun::find("elite").unwrap().moves();
        assert_eq!(kicks, ["world/pistol/pistol_elite/shoot_right1_elite"]);
        assert!(Gun::find("banana").is_err());
    }

    #[test]
    fn what_was_bound_comes_back_in_metres() {
        // One inch along the game's Y and its Z.
        let back = [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 1.0],
            [0.0, 0.0, 1.0, 1.0],
        ];
        let whole = metric(&back);
        assert_eq!(whole[12..], [0.0, METRES, METRES, 1.0]);
        // Up in the browser is up in the game.
        assert_eq!(whole[4..8], [0.0, 0.0, 1.0, 0.0]);
    }
}
