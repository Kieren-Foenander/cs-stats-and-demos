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
    pub kill_feed: bool,
}

impl Default for Look {
    fn default() -> Self {
        Self {
            grade: Grade::Warm,
            blur: 0.5,
            bars: 0.0,
            crosshair: true,
            kill_feed: true,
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
    /// Seconds into the track where the movie starts. Left out, the first kill
    /// lands where the music opens up.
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
    /// Why it is there, for whoever reads the script.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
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
    /// metres above the ground it points, their chest if left out.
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
}

fn normal() -> f32 {
    50.0
}
