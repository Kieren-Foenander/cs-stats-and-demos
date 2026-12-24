//! From a script to the moment and the camera of every frame.

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::{Value, json};

use super::library::{self, Tune};
use super::rig::{self, PLACES, Take, View};
use super::script::{Camera, Caption, ClockStyle, EffectKind, Enter, Look, Script, Shot};
use super::set::Set;
use super::timing::{Clock, land, part};
use super::wall::Wall;
use crate::loaded::LoadedMatch;
use crate::match_facts::PlayerId;

/// Longer movies than this would take hours and fill the disk.
const LONGEST: f32 = 15.0 * 60.0;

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

/// The music from beginning to end.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Score {
    #[serde(skip)]
    pub files: Vec<PathBuf>,
    pub parts: Vec<Part>,
    /// Every beat, in seconds of film.
    pub beats: Vec<f32>,
}

/// A stretch in which the music does one thing.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    /// Which of the files.
    pub file: usize,
    /// The second of the film it begins at, and the second of the file.
    pub start: f32,
    pub from: f32,
    pub volume: f32,
    /// In hertz, 0 for all of it.
    pub muffle: f32,
    pub fade: f32,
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
    /// The second of the shot the caption appears at.
    pub said: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock: Option<ClockStyle>,
    /// Who words stand behind, by place in the match. Nobody where a bullet
    /// hits: up close there they would cover it all.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<usize>,
    /// Who shows through walls, by place in the match.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub xray: Option<usize>,
    /// How many times closer a kill is, seen with the hero's eyes.
    pub zoom: f32,
    /// Where on the map the clock is painted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wall: Option<Wall>,
    pub sounds: Vec<Sound>,
    pub loud: f32,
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

/// A sound the game does not make, in seconds of the shot.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sound {
    pub kind: EffectKind,
    pub from: f32,
    pub to: f32,
    pub volume: f32,
}

pub struct Cut {
    pub reel: Reel,
    /// The script as filmed: times on the beat and cameras chosen.
    pub script: Script,
    /// What whoever wrote the script should know.
    pub notes: Vec<String>,
}

/// Puts a script on film without drawing it yet.
pub fn plan(script: &Script, loaded: &LoadedMatch) -> Result<Cut> {
    let mut set = Set::new(&loaded.facts, loaded.player, loaded.mesh.as_ref());
    set.hero = set.player(&script.hero)?;
    cut(&set, script)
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
    let music = compose(set, &mut script, &kills, &mut notes);
    let mut shots = Vec::new();
    let mut now = 0.0;
    for (index, shot) in script.shots.iter_mut().enumerate() {
        let clock = Clock::new(shot);
        let take = match (rig::film(set, shot, &clock), shot.camera.anywhere()) {
            // Its times moved onto the beat, and there it does not fit.
            (Err(_), Some(camera)) => {
                shot.camera = camera;
                notes.push(format!(
                    "Shot {} had no room for its camera, so another was chosen.",
                    index + 1
                ));
                rig::film(set, shot, &clock)
            }
            (take, _) => take,
        }
        .with_context(|| format!("shot {}", index + 1))?;
        if take.seen < 0.75 {
            notes.push(format!(
                "Shot {} shows who it is about only {:.0}% of the time; try another camera or other ticks.",
                index + 1,
                take.seen * 100.0
            ));
        }
        if shot.clock == Some(ClockStyle::Wall) && take.wall.is_none() {
            notes.push(format!(
                "Shot {} has no wall in view for the clock; try another camera.",
                index + 1
            ));
        }
        shots.push(piece(shot, &clock, &take, &kills, now, set)?);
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
    shot: &Shot,
    clock: &Clock,
    take: &Take,
    kills: &[i32],
    start: f32,
    set: &Set,
) -> Result<Piece> {
    let count = (clock.length() * PLACES).ceil().max(1.0) as usize + 1;
    let round = span(set, shot.round).unwrap_or_default();
    let seat = |who: &Option<String>| {
        who.as_ref()
            .map(|who| set.seat(set.player(who)?))
            .transpose()
    };
    let second = |tick: Option<i32>, otherwise: i32| clock.second(tick.unwrap_or(otherwise) as f32);
    Ok(Piece {
        round: shot.round,
        start,
        seconds: clock.length(),
        enter: shot.enter,
        caption: shot.caption.clone(),
        said: second(shot.caption.as_ref().and_then(|it| it.at), shot.from),
        clock: shot.clock,
        about: about(set, &shot.camera)
            .map(|who| set.seat(who))
            .transpose()?,
        xray: seat(&shot.xray)?,
        zoom: shot.zoom.unwrap_or(1.0).clamp(1.0, 8.0),
        wall: take.wall,
        sounds: shot
            .sounds
            .iter()
            .map(|sound| Sound {
                kind: sound.kind,
                from: second(sound.from, shot.from),
                to: second(sound.to, shot.to),
                volume: sound.volume,
            })
            .collect(),
        loud: shot.loud,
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
    })
}

/// Who a camera is on: the hero unless it says otherwise.
fn about(set: &Set, camera: &Camera) -> Option<PlayerId> {
    match camera {
        Camera::Eyes { who }
        | Camera::Follow { who, .. }
        | Camera::Tripod { who, .. }
        | Camera::Descend { who, .. } => set.player(who).ok(),
        Camera::Duel { .. } | Camera::Path { .. } => Some(set.hero),
        Camera::Bullet { .. } => None,
    }
}

/// The tracks of a movie, each listened to once.
#[derive(Default)]
struct Shelf {
    tracks: Vec<(String, Tune)>,
    notes: Vec<String>,
}

impl Shelf {
    fn find(&mut self, track: &str) -> Option<usize> {
        if let Some(known) = self.tracks.iter().position(|(name, _)| name == track) {
            return Some(known);
        }
        match library::tune(track) {
            Err(problem) => {
                self.notes
                    .push(format!("There is no music from {track}: {problem:#}."));
                None
            }
            Ok(tune) => {
                self.tracks.push((track.to_owned(), tune));
                Some(self.tracks.len() - 1)
            }
        }
    }

    /// The beats of whatever a part plays, in seconds of film.
    fn beats(&self, part: &Part) -> Vec<f32> {
        if part.volume <= 0.0 {
            return Vec::new();
        }
        self.tracks[part.file]
            .1
            .beats
            .iter()
            .map(|beat| beat - part.from + part.start)
            .filter(|beat| *beat >= part.start - 0.01)
            .collect()
    }
}

/// Puts the music under the shots and, if it is to be in time, the shots on
/// the music.
fn compose(
    set: &Set,
    script: &mut Script,
    kills: &[i32],
    notes: &mut Vec<String>,
) -> Option<Score> {
    let mut shelf = Shelf::default();
    let mut parts: Vec<Part> = Vec::new();
    let in_time = script.music.as_ref().is_none_or(|music| music.sync);
    let mut beats = Vec::new();
    if let Some(music) = &mut script.music
        && let Some(file) = shelf.find(&music.track)
    {
        let start = music
            .start
            .unwrap_or_else(|| opening(&shelf.tracks[file].1));
        music.start = Some(start);
        let part = Part {
            file,
            start: 0.0,
            from: start,
            volume: music.volume,
            muffle: 0.0,
            fade: 0.4,
        };
        beats = if in_time {
            shelf.beats(&part)
        } else {
            Vec::new()
        };
        parts.push(part);
    }
    let mut now = 0.0;
    for shot in &mut script.shots {
        let (first, last) = span(set, shot.round).unwrap_or((shot.from, shot.to));
        land(shot, now, &beats, kills, first);
        if let Some(cue) = shot.music.clone() {
            let clock = Clock::new(shot);
            let on = clock.second(cue.at.unwrap_or(shot.from) as f32);
            let before = parts.last();
            let next = match &cue.track {
                Some(track) => shelf.find(track),
                None => before.map(|part| part.file),
            };
            if let Some(file) = next {
                let same = before.filter(|part| part.file == file);
                let (start, from) = match (cue.start, cue.lands) {
                    (_, Some(second)) => (now + (on - second).max(0.0), (second - on).max(0.0)),
                    (Some(second), None) => (now + on, second),
                    // It plays on.
                    (None, None) => (
                        now + on,
                        same.map_or(0.0, |part| part.from + now + on - part.start),
                    ),
                };
                let part = Part {
                    file,
                    start,
                    from,
                    volume: cue.volume.or(same.map(|part| part.volume)).unwrap_or(1.0),
                    muffle: cue.muffle.or(same.map(|part| part.muffle)).unwrap_or(0.0),
                    fade: cue.fade.unwrap_or(0.05).max(0.005),
                };
                beats = if in_time {
                    shelf.beats(&part)
                } else {
                    Vec::new()
                };
                parts.push(part);
            }
        }
        part(shot, now, &beats, kills, last);
        now += Clock::new(shot).length();
    }
    notes.append(&mut shelf.notes);
    let heard = parts
        .iter()
        .enumerate()
        .flat_map(|(index, part)| {
            let until = parts.get(index + 1).map_or(now, |next| next.start);
            let beats = shelf.beats(part).into_iter();
            beats.take_while(move |beat| *beat < until - 0.01)
        })
        .collect();
    (!parts.is_empty()).then(|| Score {
        beats: heard,
        files: shelf
            .tracks
            .into_iter()
            .map(|(_, tune)| tune.file)
            .collect(),
        parts,
    })
}

/// Where a movie begins in a track: right where it opens up, unless that is so
/// late that little of it would be left.
fn opening(tune: &Tune) -> f32 {
    let last = tune.beats.last().copied().unwrap_or(0.0);
    tune.best
        .iter()
        .chain(&tune.drops)
        .copied()
        .find(|drop| last - drop > 60.0)
        .unwrap_or(0.0)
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
