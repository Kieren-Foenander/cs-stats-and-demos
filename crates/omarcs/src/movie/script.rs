//! What a movie shows, as people and agents write it.

use serde::{Deserialize, Serialize};

pub const HERO: &str = "hero";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Script {
    #[serde(default)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    /// The match, as `list_matches` names it.
    pub match_id: String,
    /// SteamID64 or name of who the movie is about, called "hero" in shots.
    pub hero: String,
    #[serde(default)]
    pub map: String,
    #[serde(default = "wide")]
    pub size: [u32; 2],
    #[serde(default = "smooth")]
    pub fps: u32,
    #[serde(default)]
    pub look: Look,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music: Option<Music>,
    pub shots: Vec<Shot>,
}

fn wide() -> [u32; 2] {
    [1920, 1080]
}

fn smooth() -> u32 {
    60
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Look {
    /// The colours: game, warm, cold, or noir.
    pub grade: Grade,
    /// The share of a frame the shutter is open, 0 for no motion blur.
    pub blur: f32,
    /// Width over height of the picture between black bars, 0 for none.
    pub bars: f32,
    /// Whether the hero's crosshair shows in shots out of their eyes.
    pub crosshair: bool,
    /// Whether the hero's kills of the round pile up in the corner.
    pub kill_feed: bool,
    /// Whether the deaths of the hero's team are in that corner too.
    pub losses: bool,
}

impl Default for Look {
    fn default() -> Self {
        Self {
            grade: Grade::Warm,
            blur: 0.5,
            bars: 0.0,
            crosshair: true,
            kill_feed: true,
            losses: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Grade {
    Game,
    Warm,
    Cold,
    Noir,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Music {
    /// `kit/piece` of a CS2 music kit, or the path of an audio file.
    pub track: String,
    /// Seconds into the track where the movie starts. Left out, it
    /// starts where the music opens up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<f32>,
    #[serde(default = "full")]
    pub volume: f32,
    /// Moves cuts and kills onto the beat by a fraction of a second.
    #[serde(default = "yes")]
    pub sync: bool,
}

impl Music {
    /// A track as it is, starting wherever it fits best.
    pub fn of(track: String) -> Self {
        Self {
            track,
            start: None,
            volume: full(),
            sync: yes(),
        }
    }
}

fn full() -> f32 {
    1.0
}

fn yes() -> bool {
    true
}

/// One uninterrupted piece of film.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shot {
    pub round: usize,
    /// The first and last Demo tick; there are 64 in a second.
    pub from: i32,
    pub to: i32,
    pub camera: Camera,
    /// 1 is as it was, 0.3 slow motion.
    #[serde(default = "full")]
    pub speed: f32,
    /// Slower or faster stretches inside the shot.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ramps: Vec<Ramp>,
    /// How the shot begins.
    #[serde(default)]
    pub enter: Enter,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<Caption>,
    /// Shows the time the round has left, or the bomb once it is planted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clock: Option<ClockStyle>,
    /// Someone whose shape shows through walls: "hero", a name or a SteamID64.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xray: Option<String>,
    /// Out of the hero's eyes: how many times closer the picture rushes at what
    /// they aim at as they kill.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom: Option<f32>,
    /// What the music does from here on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music: Option<Cue>,
    /// Sounds the game does not make.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sounds: Vec<Effect>,
    /// How loud the game is in this shot.
    #[serde(default = "full", skip_serializing_if = "is_full")]
    pub loud: f32,
    /// Why it is there, for whoever reads the script.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
}

fn is_full(value: &f32) -> bool {
    *value == 1.0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClockStyle {
    /// At the top, where the game has it.
    Small,
    /// Across the picture, behind the hero.
    Big,
    /// Painted on a wall or the floor of the map.
    Wall,
}

/// A change in the music at a tick of a shot. What is left out stays as it was.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Cue {
    /// The tick it happens at, the start of the shot if left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track: Option<String>,
    /// The second of the track to play from at that tick.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<f32>,
    /// Instead of `start`: the second of the track that is to land on that
    /// tick. The music before it plays from the start of the shot.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lands: Option<f32>,
    /// 0 is silence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume: Option<f32>,
    /// Takes away everything above so many hertz, as if it played next door;
    /// 0 opens it up again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muffle: Option<f32>,
    /// Seconds the change takes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fade: Option<f32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Effect {
    pub kind: EffectKind,
    /// The first and last tick, those of the shot if left out. A riser ends
    /// and a boom begins there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<i32>,
    #[serde(default = "full")]
    pub volume: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EffectKind {
    Heartbeat,
    /// A clock, once for every second of the round.
    Ticking,
    /// Swells up and stops dead at its end.
    Riser,
    /// One deep hit.
    Boom,
    /// A low, uneasy tone.
    Drone,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ramp {
    pub from: i32,
    pub to: i32,
    pub speed: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Enter {
    #[default]
    Cut,
    /// The camera whips round from the last shot into this one.
    Whip,
    /// Through a flash of white.
    Flash,
    /// Out of black.
    Fade,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Caption {
    pub text: String,
    #[serde(default)]
    pub small: String,
    #[serde(default)]
    pub style: CaptionStyle,
    /// The tick it appears at, the start of the shot if left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<i32>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptionStyle {
    /// The name of the movie, big, with the small text under it.
    Title,
    /// A word or two that land hard, such as ACE.
    #[default]
    Punch,
    /// In a corner, such as who someone is.
    Corner,
}

/// Where the film is shot from. `who` is "hero", a name or a SteamID64.
/// Whatever is left out is found by trying what works at that place on the map.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Camera {
    /// What someone saw, with their gun in front.
    Eyes {
        #[serde(default = "hero")]
        who: String,
    },
    /// Moves along with someone. Angle 0 is in front of them, 90 to their
    /// left, 180 behind; metres; `drift` is how far round it goes in degrees.
    Follow {
        #[serde(default = "hero")]
        who: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        angle: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        distance: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        height: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        drift: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fov: Option<f32>,
    },
    /// Stands still and turns after someone who comes past. `aim` is how many
    /// metres above the ground it points, their chest if left out; `push` slides
    /// it nearer.
    Tripod {
        #[serde(default = "hero")]
        who: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        angle: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        distance: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        height: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fov: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        aim: Option<f32>,
        /// Metres it moves nearer from start to end; less than 0 is away.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        push: Option<f32>,
    },
    /// Two people in one picture: past `near`, onto `far`.
    Duel {
        #[serde(default = "hero")]
        near: String,
        far: String,
    },
    /// Rides along with the bullet that killed someone at `tick`.
    Bullet { tick: i32 },
    /// Comes down onto someone from high above the map.
    Descend {
        #[serde(default = "hero")]
        who: String,
        /// Metres above them at the start.
        #[serde(default = "high")]
        height: f32,
    },
    /// Exactly along these points.
    Path { points: Vec<Point> },
}

impl Camera {
    /// The same camera with its place left to be found, if it can be.
    pub fn anywhere(&self) -> Option<Self> {
        match self {
            Self::Follow { who, .. } => Some(Self::Follow {
                who: who.clone(),
                angle: None,
                distance: None,
                height: None,
                drift: None,
                fov: None,
            }),
            Self::Tripod { who, push, .. } => Some(Self::Tripod {
                who: who.clone(),
                angle: None,
                distance: None,
                height: None,
                fov: None,
                aim: None,
                push: *push,
            }),
            _ => None,
        }
    }
}

fn hero() -> String {
    HERO.to_owned()
}

fn high() -> f32 {
    28.0
}

/// A place for the camera in the game's own units (inches, z up) and angles
/// (degrees, pitch down).
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Point {
    pub tick: i32,
    pub at: [f32; 3],
    pub pitch: f32,
    pub yaw: f32,
    #[serde(default)]
    pub roll: f32,
    #[serde(default = "normal")]
    pub fov: f32,
    /// How many metres away it is sharp.
    #[serde(default = "arm")]
    pub focus: f32,
    /// How far the lens is open: 0 is sharp everywhere, 1 blurs what is not in
    /// focus.
    #[serde(default)]
    pub open: f32,
}

fn arm() -> f32 {
    4.0
}

fn normal() -> f32 {
    50.0
}
