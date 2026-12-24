//! From a script to the moment and the camera of every frame.

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::{Value, json};

use super::library;
use super::rig::{self, PLACES, Take, View};
use super::script::{Camera, Caption, Enter, Look, Script};
use super::set::Set;
use super::timing::{Clock, sync};

/// Longer movies than this would take hours and fill the disk.
const LONGEST: f32 = 15.0 * 60.0;
/// Seconds of music under the title when nothing says where it starts.
const RUN_UP: f32 = 0.0;

/// A movie with nothing left to decide. The website draws exactly this.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reel {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub match_id: String,
    pub map: String,
    /// Places a second in `ticks` and `views`.
    pub places: f32,
    pub hero: usize,
    pub size: [u32; 2],
    pub fps: u32,
    pub look: Look,
    pub seconds: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub music: Option<Score>,
    pub shots: Vec<Piece>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Score {
    pub track: String,
    #[serde(skip)]
    pub file: PathBuf,
    pub start: f32,
    pub volume: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Piece {
    pub round: usize,
    pub start: f32,
    pub seconds: f32,
    pub enter: Enter,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<Caption>,
    /// Whose eyes it is seen with, or null.
    pub seat: Option<usize>,
    pub ticks: Vec<f32>,
    /// `[x, y, z, pitch, yaw, roll, fov, focus, open]` for each place.
    pub views: Vec<[f32; 9]>,
    /// The hero's kills: the second in the shot, and which one of the round.
    pub kills: Vec<(f32, usize)>,
    #[serde(skip)]
    pub seen: f32,
}

pub struct Cut {
    pub reel: Reel,
    /// The script as filmed: times on the beat and cameras chosen.
    pub script: Script,
    /// What whoever wrote the script should know.
    pub notes: Vec<String>,
}

pub fn cut(set: &Set, script: &Script) -> Result<Cut> {
    let mut script = script.clone();
    if script.shots.is_empty() {
        bail!("the movie has no shots");
    }
    let [width, height] = script.size;
    if !(320..=3840).contains(&width)
        || !(240..=2160).contains(&height)
        || width % 2 + height % 2 > 0
    {
        bail!(
            "a picture of {width} by {height} cannot be made; use even numbers up to 3840 by 2160"
        );
    }
    script.fps = script.fps.clamp(24, 120);
    for (index, shot) in script.shots.iter().enumerate() {
        let (first, last) = span(set, shot.round).with_context(|| format!("shot {}", index + 1))?;
        if shot.from < first || shot.to > last || shot.to - shot.from < 4 {
            bail!(
                "shot {} runs from tick {} to {}, but round {} has ticks {first} to {last}",
                index + 1,
                shot.from,
                shot.to,
                shot.round
            );
        }
    }
    let mut notes = Vec::new();
    let kills = set
        .facts
        .kills
        .iter()
        .filter(|kill| kill.attacker == Some(set.hero) && kill.attacker_side != kill.victim_side)
        .map(|kill| kill.tick)
        .collect::<Vec<_>>();
    let music = match &mut script.music {
        None => None,
        Some(music) => match library::tune(&music.track) {
            Err(problem) => {
                notes.push(format!("There is no music: {problem:#}."));
                None
            }
            Ok(tune) => {
                let start = music.start.unwrap_or_else(|| {
                    // The first kill lands where the music opens up.
                    let mut now = 0.0;
                    let first = script.shots.iter().find_map(|shot| {
                        let clock = Clock::new(shot);
                        let kill = kills
                            .iter()
                            .find(|kill| (shot.from..=shot.to).contains(kill));
                        let at = kill.map(|kill| now + clock.second(*kill as f32));
                        now += clock.length();
                        at
                    });
                    first
                        .and_then(|first| {
                            tune.best
                                .iter()
                                .chain(&tune.drops)
                                .map(|drop| drop - first)
                                .find(|start| *start >= 0.0)
                        })
                        .unwrap_or(RUN_UP)
                });
                if music.sync {
                    let beats = tune
                        .beats
                        .iter()
                        .map(|beat| beat - start)
                        .filter(|beat| *beat >= 0.0)
                        .collect::<Vec<_>>();
                    sync(&mut script.shots, &beats, &kills, |shot| {
                        span(set, shot.round).unwrap_or((shot.from, shot.to))
                    });
                }
                music.start = Some(start);
                Some(Score {
                    track: music.track.clone(),
                    file: tune.file,
                    start,
                    volume: music.volume,
                })
            }
        },
    };
    let mut shots = Vec::new();
    let mut now = 0.0;
    for (index, shot) in script.shots.iter_mut().enumerate() {
        let clock = Clock::new(shot);
        let take = rig::film(set, shot, &clock).with_context(|| format!("shot {}", index + 1))?;
        if take.seen < 0.75 {
            notes.push(format!(
                "Shot {} shows who it is about only {:.0}% of the time; try another camera or other ticks.",
                index + 1,
                take.seen * 100.0
            ));
        }
        shots.push(piece(shot, &clock, &take, &kills, now, set));
        now += clock.length();
        if let Some(camera) = take.chosen {
            shot.camera = camera;
        }
    }
    if now > LONGEST {
        bail!("that would be {now:.0} seconds long; the most is {LONGEST:.0}");
    }
    script.map = set.facts.map.clone();
    let reel = Reel {
        id: script.id.clone(),
        title: script.title.clone(),
        subtitle: script.subtitle.clone(),
        match_id: script.match_id.clone(),
        map: script.map.clone(),
        places: PLACES,
        hero: set.seat(set.hero)?,
        size: script.size,
        fps: script.fps,
        look: script.look.clone(),
        seconds: now,
        music,
        shots,
    };
    Ok(Cut {
        reel,
        script,
        notes,
    })
}

fn piece(
    shot: &super::script::Shot,
    clock: &Clock,
    take: &Take,
    kills: &[i32],
    start: f32,
    set: &Set,
) -> Piece {
    let count = (clock.length() * PLACES).ceil().max(1.0) as usize + 1;
    let round = span(set, shot.round).unwrap_or_default();
    Piece {
        round: shot.round,
        start,
        seconds: clock.length(),
        enter: shot.enter,
        caption: shot.caption.clone(),
        seat: take.seat,
        ticks: (0..count)
            .map(|place| clock.tick(place as f32 / PLACES))
            .collect(),
        views: take
            .views
            .iter()
            .map(
                |View {
                     at,
                     pitch,
                     yaw,
                     roll,
                     fov,
                     focus,
                     open,
                 }| {
                    [
                        at[0], at[1], at[2], *pitch, *yaw, *roll, *fov, *focus, *open,
                    ]
                },
            )
            .collect(),
        kills: kills
            .iter()
            .filter(|kill| (round.0..=round.1).contains(*kill))
            .enumerate()
            .filter(|(_, kill)| (shot.from..=shot.to).contains(*kill))
            .map(|(before, kill)| (clock.second(*kill as f32), before + 1))
            .collect(),
        seen: take.seen,
    }
}

/// The ticks a shot of a round may use.
fn span(set: &Set, round: usize) -> Result<(i32, i32)> {
    let fact = round
        .checked_sub(1)
        .and_then(|index| set.facts.rounds.get(index))
        .with_context(|| format!("there is no round {round}"))?;
    Ok((
        fact.freeze_end_tick
            .unwrap_or(fact.start_tick)
            .max(fact.start_tick),
        fact.official_end_tick.max(fact.end_tick),
    ))
}

fn hundredths(value: f32) -> f64 {
    (f64::from(value) * 100.0).round() / 100.0
}

/// The movie as a list, for people and agents to read.
pub fn describe(cut: &Cut) -> Value {
    json!({
        "seconds": hundredths(cut.reel.seconds),
        "shots": cut.reel.shots.iter().zip(&cut.script.shots).enumerate().map(|(index, (piece, shot))| json!({
            "shot": index + 1,
            "starts": hundredths(piece.start),
            "lasts": hundredths(piece.seconds),
            "camera": match shot.camera {
                Camera::Eyes { .. } => "eyes", Camera::Follow { .. } => "follow", Camera::Tripod { .. } => "tripod",
                Camera::Duel { .. } => "duel", Camera::Bullet { .. } => "bullet", Camera::Descend { .. } => "descend",
                Camera::Path { .. } => "path",
            },
            "subjectVisible": hundredths(piece.seen),
            "killsAt": piece.kills.iter().map(|(second, _)| hundredths(piece.start + second)).collect::<Vec<_>>(),
            "note": shot.note,
        })).collect::<Vec<_>>(),
        "notes": cut.notes,
    })
}
