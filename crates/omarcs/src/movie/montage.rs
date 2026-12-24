//! Many movies as one: Highlights of different matches, one after another, on
//! music that never stops.
//!
//! A `Montage` names its clips in order. Each is a movie of its own, with a
//! script that can be looked at and changed like any other, in a folder inside
//! that of the montage. Songs carry on from clip to clip; a new one starts
//! with a clip, so that its drop lands on a kill of it.

use std::path::PathBuf;
#[cfg(not(target_family = "wasm"))]
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc,
};
#[cfg(not(target_family = "wasm"))]
use std::thread;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::cut::{self, Cut, Part, Score, describe};
use super::direct::{self, Place, Wish};
use super::script::{Caption, CaptionStyle, Look, Music, Script};
use super::set::Set;
use super::{files, library};
use crate::loaded::LoadedMatch;

/// Matches read ahead of the one that is being cut.
#[cfg(not(target_family = "wasm"))]
const AHEAD: usize = 2;
/// The most a drop may miss its kill by, in seconds.
const CLOSE: f32 = 0.02;
/// How long a clip lasts, more or less.
const CLIP: f32 = 16.0;
/// Pieces of the game that follow each other well, as most have 126 beats a
/// minute: the drop, and the second until which it stays loud after it.
const SET: [(&str, f32, f32); 9] = [
    ("juelz_01/mainmenu", 15.27, 90.0),
    ("knock2_01/mainmenu", 45.775, 96.0),
    ("isoxo_01/mainmenu", 45.72, 84.0),
    ("knock2_02/mainmenu", 78.101, 118.0),
    ("knock2_02/mainmenu", 184.769, 228.0),
    ("fool_01/mainmenu", 34.916, 220.0),
    ("juelz_01/mainmenu", 137.174, 180.0),
    ("knock2_01/mainmenu", 144.893, 192.0),
    ("shockone_01/mainmenu", 154.0, 196.0),
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Montage {
    #[serde(default)]
    pub id: String,
    pub title: String,
    /// The clips in order, by number. Clip 3 of the montage `best` is the
    /// movie `best.3`.
    pub clips: Vec<usize>,
    #[serde(default)]
    pub music: Vec<Song>,
}

/// A piece of music that begins with a clip and plays until the next one does.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Song {
    /// `kit/piece` of a CS2 music kit, or the path of an audio file.
    pub track: String,
    /// The number of the clip it begins with.
    pub clip: usize,
    /// The second of the track that lands on a kill of that clip, such as its
    /// drop. What is before it plays from the start of the clip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lands: Option<f32>,
    /// Which kill of the clip that is, counted from 1.
    #[serde(default = "first")]
    pub kill: usize,
    /// Instead of `lands`: the second of the track the clip starts at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<f32>,
    #[serde(default = "full")]
    pub volume: f32,
}

fn first() -> usize {
    1
}

fn full() -> f32 {
    1.0
}

/// One Highlight for a montage.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pick {
    #[serde(rename = "match")]
    pub match_id: String,
    pub highlight: String,
}

/// A montage with nothing left to decide.
pub struct Film {
    pub montage: Montage,
    pub clips: Vec<Cut>,
    /// The second of the film every clip starts at.
    pub starts: Vec<f32>,
    pub seconds: f32,
    pub score: Option<Score>,
    pub notes: Vec<String>,
}

pub fn clip_id(id: &str, clip: usize) -> String {
    format!("{id}.{clip}")
}

/// Does something with every match in order. In the browser there is one pair
/// of hands.
#[cfg(target_family = "wasm")]
fn each<T>(
    matches: &[String],
    mut work: impl FnMut(usize, &LoadedMatch) -> Result<T>,
) -> Result<Vec<T>> {
    matches
        .iter()
        .enumerate()
        .map(|(index, id)| work(index, &LoadedMatch::open(id)?))
        .collect()
}

#[cfg(target_family = "wasm")]
use each as all;

/// Reads matches a little ahead, as that takes longer than cutting them.
#[cfg(not(target_family = "wasm"))]
fn each<T: Send>(
    matches: &[String],
    mut work: impl FnMut(usize, &LoadedMatch) -> Result<T>,
) -> Result<Vec<T>> {
    thread::scope(|scope| {
        let mut done = Vec::new();
        let mut waiting = std::collections::VecDeque::new();
        let mut next = 0;
        for index in 0..matches.len() {
            while next < matches.len() && next <= index + AHEAD {
                let (tell, told) = mpsc::channel();
                let id = &matches[next];
                scope.spawn(move || {
                    let _ = tell.send(LoadedMatch::open(id));
                });
                waiting.push_back(told);
                next += 1;
            }
            let loaded = waiting
                .pop_front()
                .context("a match was not read")?
                .recv()
                .context("a match could not be read")??;
            done.push(work(index, &loaded)?);
        }
        Ok(done)
    })
}

/// Does something with every match, several at a time, in any order.
#[cfg(not(target_family = "wasm"))]
fn all<T: Send>(
    matches: &[String],
    work: impl Fn(usize, &LoadedMatch) -> Result<T> + Sync,
) -> Result<Vec<T>> {
    let next = AtomicUsize::new(0);
    let hands = thread::available_parallelism().map_or(1, |cores| cores.get().div_ceil(4));
    let mut done = thread::scope(|scope| {
        let hands = (0..hands.min(matches.len()))
            .map(|_| {
                scope.spawn(|| {
                    let mut mine = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(id) = matches.get(index) else {
                            return mine;
                        };
                        let result = LoadedMatch::open(id).and_then(|loaded| work(index, &loaded));
                        mine.push((index, result));
                    }
                })
            })
            .collect::<Vec<_>>();
        hands
            .into_iter()
            .flat_map(|hand| hand.join().unwrap_or_default())
            .collect::<Vec<_>>()
    });
    if done.len() < matches.len() {
        bail!("a match could not be read");
    }
    done.sort_by_key(|(index, _)| *index);
    done.into_iter().map(|(_, result)| result).collect()
}

/// Chooses Highlights that fill some seconds, from a list of them with the best
/// first, and puts them in order: a strong one to begin with, the best at the
/// end, and next to each other different maps.
pub fn choose(found: &[Value], seconds: f32) -> Vec<Pick> {
    let count = ((seconds / CLIP).round() as usize).max(1);
    let mut left = found
        .iter()
        .filter(|found| found["demoOnDisk"] == true)
        .collect::<Vec<_>>();
    let mut chosen: Vec<&Value> = Vec::new();
    while chosen.len() < count && !left.is_empty() {
        let worth = |found: &Value| {
            let same = |field: &str| {
                let times = chosen.iter().filter(|other| other[field] == found[field]);
                times.count() as i32
            };
            found["points"].as_f64().unwrap_or(0.0)
                * 0.85_f64.powi(same("map"))
                * 0.6_f64.powi(same("match"))
        };
        let mut best = 0;
        for index in 1..left.len() {
            if worth(left[index]) > worth(left[best]) {
                best = index;
            }
        }
        chosen.push(left.remove(best));
    }
    let mut order = Vec::new();
    let last = (chosen.len() > 1).then(|| chosen.remove(0));
    while !chosen.is_empty() {
        let before = order.last().map(|found: &&Value| &found["map"]);
        let next = chosen
            .iter()
            .position(|found| Some(&found["map"]) != before)
            .unwrap_or(0);
        order.push(chosen.remove(next));
    }
    order.extend(last);
    order
        .into_iter()
        .filter_map(|found| {
            Some(Pick {
                match_id: found["match"].as_str()?.into(),
                highlight: found["highlight"].as_str()?.into(),
            })
        })
        .collect()
}

/// Music for clips of these lengths: a new song whenever the one that plays is
/// about to get quiet, with its drop on the first kill of the clip.
fn songs(clips: &[usize], lengths: &[f32], there: impl Fn(&str) -> bool) -> Vec<Song> {
    /// How long into a clip its first kill comes, at most times.
    const KILL: f32 = 3.0;
    let set = SET
        .iter()
        .filter(|(track, ..)| there(track))
        .collect::<Vec<_>>();
    let mut songs = Vec::new();
    let mut left = 0.0;
    for (clip, length) in clips.iter().zip(lengths) {
        // Half a clip of it being quiet is worse than a song that ends early.
        if left < length / 2.0
            && let Some((track, lands, until)) = set.get(songs.len() % set.len().max(1))
        {
            songs.push(Song {
                track: (*track).into(),
                clip: *clip,
                lands: Some(*lands),
                kill: 1,
                start: None,
                volume: 1.0,
            });
            left = until - lands + KILL;
        }
        left -= length;
    }
    songs
}

/// Writes the script of a clip about a Highlight.
fn clip_about(
    pick: &Pick,
    title: Option<String>,
    look: &Look,
    place: Place,
    loaded: &LoadedMatch,
) -> Result<Cut> {
    let found = crate::highlights::detect(&loaded.facts, loaded.player);
    let highlight = found
        .iter()
        .find(|highlight| highlight.id == pick.highlight)
        .with_context(|| {
            format!(
                "match {} has no highlight {}",
                pick.match_id, pick.highlight
            )
        })?;
    let set = Set::new(&loaded.facts, loaded.player, loaded.mesh.as_ref());
    let script = direct::direct(
        &set,
        &pick.match_id,
        &[highlight],
        Wish {
            title,
            music: None,
            look: look.clone(),
            drop: None,
            place,
        },
    )?;
    // Choosing cameras takes long, so it is done here, once.
    cut::plan(&script, loaded)
}

/// Writes a montage about some Highlights, in the order they come in. Without
/// songs it gets some that suit it.
pub fn write(
    title: Option<String>,
    picks: &[Pick],
    music: Option<Vec<Song>>,
    look: &Look,
) -> Result<Film> {
    if picks.is_empty() {
        bail!("a montage needs highlights");
    }
    let matches = picks
        .iter()
        .map(|pick| pick.match_id.clone())
        .collect::<Vec<_>>();
    let cuts = all(&matches, |index, loaded| {
        let place = match index {
            _ if picks.len() == 1 => Place::Alone,
            0 => Place::First,
            _ if index + 1 == picks.len() => Place::Last,
            _ => Place::Middle,
        };
        clip_about(&picks[index], title.clone(), look, place, loaded)
    })?;
    let clips = (1..=cuts.len()).collect::<Vec<_>>();
    let lengths = cuts.iter().map(|cut| cut.reel.seconds).collect::<Vec<_>>();
    let mut scripts = cuts.into_iter().map(|cut| cut.script).collect::<Vec<_>>();
    let montage = Montage {
        id: String::new(),
        title: title.unwrap_or_else(|| scripts[0].title.clone()),
        music: music
            .unwrap_or_else(|| songs(&clips, &lengths, |track| library::tune(track).is_ok())),
        clips,
    };
    let montage = library::found(montage, &mut scripts)?;
    plan(&montage)
}

/// What to change about a montage.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Edit {
    pub id: String,
    /// All songs anew.
    pub songs: Option<Vec<Song>>,
    /// The numbers of the clips that stay, in their new order.
    pub order: Option<Vec<usize>>,
    /// Highlights that become clips of their own, before the last one. They
    /// get the next free numbers.
    pub add: Vec<Pick>,
}

/// Changes a montage, unless what comes out would not work.
pub fn change(edit: Edit) -> Result<Film> {
    let id = edit.id.as_str();
    let old = library::open_montage(id)?;
    let mut new = old.clone();
    if !edit.add.is_empty() {
        let matches = edit
            .add
            .iter()
            .map(|pick| pick.match_id.clone())
            .collect::<Vec<_>>();
        let model = library::open(&clip_id(id, old.clips[0]))?;
        let cuts = all(&matches, |index, loaded| {
            clip_about(
                &edit.add[index],
                Some(old.title.clone()),
                &model.look,
                Place::Middle,
                loaded,
            )
        })?;
        let mut added = Vec::new();
        for cut in cuts {
            let mut script = cut.script;
            let number = library::next_clip(id)?;
            script.id = clip_id(id, number);
            (script.size, script.fps) = (model.size, model.fps);
            library::save_new(&script)?;
            added.push(number);
        }
        let end = new.clips.len() - 1;
        new.clips.splice(end..end, added);
    }
    if let Some(order) = edit.order {
        if let Some(twice) = order
            .iter()
            .enumerate()
            .find(|(index, clip)| order[..*index].contains(clip))
        {
            bail!("clip {} is in the order twice", twice.1);
        }
        new.clips = order;
        if new.clips.is_empty() {
            bail!("a montage needs clips");
        }
        new.music = moved(&old, &new.clips);
    }
    if let Some(songs) = edit.songs {
        new.music = songs;
    }
    let film = plan(&new)?;
    library::save_montage(&new)?;
    if old.clips[0] != new.clips[0] {
        hand_over(id, old.clips[0], new.clips[0])?;
        return plan(&new);
    }
    Ok(film)
}

/// The songs for another order of the clips: they stay where they are in the
/// film and begin with whatever clip is there now.
fn moved(old: &Montage, clips: &[usize]) -> Vec<Song> {
    let mut songs: Vec<Song> = Vec::new();
    for song in &old.music {
        let place = old.clips.iter().position(|clip| *clip == song.clip);
        let Some(clip) = place.and_then(|place| clips.get(place)) else {
            continue;
        };
        // That clip may have fewer kills.
        songs.push(Song {
            clip: *clip,
            kill: if *clip == song.clip { song.kill } else { 1 },
            ..song.clone()
        });
    }
    songs
}

/// The title belongs to whatever clip comes first.
fn hand_over(id: &str, from: usize, to: usize) -> Result<()> {
    let [mut old, mut new] = [
        library::open(&clip_id(id, from))?,
        library::open(&clip_id(id, to))?,
    ];
    let titled = |shot: &&mut super::script::Shot| {
        shot.caption
            .as_ref()
            .is_some_and(|caption| caption.style == CaptionStyle::Title)
    };
    let Some(title) = old
        .shots
        .iter_mut()
        .find(titled)
        .and_then(|shot| shot.caption.take())
    else {
        return Ok(());
    };
    if new.shots.iter_mut().find(titled).is_none()
        && let Some(shot) = new.shots.first_mut()
    {
        shot.caption = Some(Caption { at: None, ..title });
    }
    library::save(&mut old)?;
    library::save(&mut new)
}

/// Cuts every clip onto the music, in order.
pub fn plan(montage: &Montage) -> Result<Film> {
    let scripts = montage
        .clips
        .iter()
        .map(|clip| library::open(&clip_id(&montage.id, *clip)))
        .collect::<Result<Vec<_>>>()?;
    if scripts.is_empty() {
        bail!("the montage has no clips");
    }
    if let Some(song) = montage
        .music
        .iter()
        .find(|song| !montage.clips.contains(&song.clip))
    {
        bail!(
            "{} begins with clip {}, which is not in the montage",
            song.track,
            song.clip
        );
    }
    let [size, fps] = [scripts[0].size, [scripts[0].fps; 2]];
    if scripts
        .iter()
        .any(|script| script.size != size || script.fps != fps[0])
    {
        bail!("all clips need the same size and fps");
    }
    let matches = scripts
        .iter()
        .map(|script| script.match_id.clone())
        .collect::<Vec<_>>();
    let mut playing: Option<Music> = None;
    let mut now = 0.0;
    let mut starts = Vec::new();
    let mut score = Mix::default();
    let mut notes = Vec::new();
    let clips = each(&matches, |index, loaded| {
        let clip = montage.clips[index];
        let song = montage.music.iter().find(|song| song.clip == clip);
        let cut = match song {
            Some(song) => begin(song, &scripts[index], loaded, &mut notes)?,
            None => with(playing.as_ref(), &scripts[index], loaded)?,
        };
        // A film is whole frames, and what follows starts where it ends.
        let fps = cut.reel.fps as f32;
        let seconds = (cut.reel.seconds * fps).round() / fps;
        starts.push(now);
        score.add(&cut, now);
        playing = score.at(now + seconds, &cut);
        now += seconds;
        notes.extend(cut.notes.iter().map(|note| format!("Clip {clip}: {note}")));
        Ok(cut)
    })?;
    Ok(Film {
        montage: montage.clone(),
        clips,
        starts,
        seconds: now,
        score: score.done(),
        notes,
    })
}

/// A clip on whatever is playing.
fn with(playing: Option<&Music>, script: &Script, loaded: &LoadedMatch) -> Result<Cut> {
    let mut script = script.clone();
    let sync = script.music.as_ref().is_none_or(|music| music.sync);
    script.music = playing.map(|music| Music {
        sync,
        ..music.clone()
    });
    cut::plan(&script, loaded)
}

/// A clip that a new song starts with.
fn begin(
    song: &Song,
    script: &Script,
    loaded: &LoadedMatch,
    notes: &mut Vec<String>,
) -> Result<Cut> {
    let mut music = Music {
        track: song.track.clone(),
        start: Some(song.start.unwrap_or(0.0)),
        volume: song.volume,
        sync: true,
    };
    let Some(lands) = song.lands else {
        return with(Some(&music), script, loaded);
    };
    // Where the kill is depends on where the beats are, which depends on where
    // the music starts. It settles, as the drop is on a beat too.
    let mut best: Option<(f32, Cut)> = None;
    for _ in 0..6 {
        let cut = with(Some(&music), script, loaded)?;
        let kill = cut
            .reel
            .shots
            .iter()
            .filter(|shot| shot.seat.is_some())
            .flat_map(|shot| shot.kills.iter().map(|(second, _)| shot.start + second))
            .nth(song.kill.max(1) - 1)
            .with_context(|| format!("clip {} does not show {} kills", song.clip, song.kill))?;
        let start = music.start.unwrap_or(0.0);
        let miss = (start + kill - lands).abs();
        if best.as_ref().is_none_or(|(least, _)| miss < *least) {
            best = Some((miss, cut));
        }
        if miss < CLOSE || lands < kill {
            break;
        }
        music.start = Some(lands - kill);
    }
    let (miss, cut) = best.context("the clip was not cut")?;
    if miss > 0.1 {
        notes.push(format!(
            "The drop of {} misses the kill in clip {} by {miss:.1} seconds; there may not be enough music before it.",
            song.track, song.clip
        ));
    }
    Ok(cut)
}

/// The music of all clips put together.
#[derive(Default)]
struct Mix {
    files: Vec<PathBuf>,
    parts: Vec<Part>,
    beats: Vec<f32>,
}

impl Mix {
    fn add(&mut self, cut: &Cut, now: f32) {
        let Some(score) = &cut.reel.music else {
            // Nothing plays here.
            if let Some(last) = self.parts.last().filter(|last| last.volume > 0.0) {
                let silent = Part {
                    volume: 0.0,
                    start: now,
                    from: last.from + now - last.start,
                    ..last.clone()
                };
                self.parts.push(silent);
            }
            return;
        };
        for (index, part) in score.parts.iter().enumerate() {
            let path = &score.files[part.file];
            let file = self
                .files
                .iter()
                .position(|known| known == path)
                .unwrap_or_else(|| {
                    self.files.push(path.clone());
                    self.files.len() - 1
                });
            let part = Part {
                file,
                start: part.start + now,
                // Songs change with a cut, not over it.
                fade: if index == 0 { 0.03 } else { part.fade },
                ..part.clone()
            };
            let plays_on = self.parts.last().is_some_and(|last| {
                last.file == part.file
                    && last.volume == part.volume
                    && last.muffle == part.muffle
                    && (last.from + part.start - last.start - part.from).abs() < CLOSE
            });
            if !plays_on {
                self.parts.push(part);
            }
        }
        self.beats.extend(score.beats.iter().map(|beat| beat + now));
    }

    /// What plays at a second, for the next clip to go on with.
    fn at(&self, second: f32, cut: &Cut) -> Option<Music> {
        let part = self.parts.last()?;
        // The script knows the track by its name, the score only the file.
        let named = cut
            .script
            .shots
            .iter()
            .filter_map(|shot| shot.music.as_ref()?.track.clone())
            .next_back()
            .or_else(|| cut.script.music.as_ref().map(|music| music.track.clone()))?;
        (part.volume > 0.0).then_some(Music {
            track: named,
            start: Some(part.from + second - part.start),
            volume: part.volume,
            sync: true,
        })
    }

    fn done(self) -> Option<Score> {
        (!self.parts.is_empty()).then_some(Score {
            files: self.files,
            parts: self.parts,
            beats: self.beats,
        })
    }
}

/// The songs that suit a montage, for whoever wants to choose.
pub fn suited() -> Value {
    SET.iter()
        .filter_map(|(track, lands, until)| {
            let tune = library::tune(track).ok()?;
            Some(json!({ "track": track, "name": tune.name, "bpm": tune.bpm.round(), "lands": rounded(*lands), "until": until }))
        })
        .collect()
}

/// What `about` says, kept until something about the montage changes, because
/// it takes a minute to find out.
pub fn told(film: &Film) -> Result<Value> {
    let about = about(film);
    let kept = json!({ "key": key(&film.montage)?, "about": about });
    files::write(&kept_at(&film.montage)?, &serde_json::to_vec(&kept)?)?;
    Ok(about)
}

pub fn known(montage: &Montage) -> Option<Value> {
    let bytes = files::read(&kept_at(montage).ok()?).ok()?;
    let mut kept = serde_json::from_slice::<Value>(&bytes).ok()?;
    (kept["key"] == key(montage).ok()?).then(|| kept["about"].take())
}

fn kept_at(montage: &Montage) -> Result<PathBuf> {
    Ok(library::folder(&montage.id)?.join("plan.json"))
}

/// Changes whenever the montage or one of its clips does.
fn key(montage: &Montage) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(env!("CARGO_PKG_VERSION"));
    hash.update(serde_json::to_vec(montage)?);
    for clip in &montage.clips {
        let script = library::open(&clip_id(&montage.id, *clip))?;
        hash.update(serde_json::to_vec(&script)?);
    }
    Ok(hash
        .finalize()
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn rounded(value: f32) -> f64 {
    (f64::from(value) * 1000.0).round() / 1000.0
}

/// The montage as a list, for people and agents to read.
pub fn about(film: &Film) -> Value {
    json!({
        "id": film.montage.id,
        "montage": film.montage,
        "seconds": rounded(film.seconds),
        "clips": film.clips.iter().zip(&film.montage.clips).zip(&film.starts).map(|((cut, clip), start)| {
            let told = describe(cut);
            json!({
                "clip": clip,
                "movie": clip_id(&film.montage.id, *clip),
                "what": cut.reel.subtitle,
                "starts": rounded(*start),
                "lasts": told["seconds"],
                "shots": cut.reel.shots.len(),
                "killsAt": cut.reel.shots.iter().filter(|shot| shot.seat.is_some())
                    .flat_map(|shot| shot.kills.iter().map(|(second, _)| rounded(start + shot.start + second)))
                    .collect::<Vec<_>>(),
            })
        }).collect::<Vec<_>>(),
        "songs": film.score.iter().flat_map(|score| &score.parts).map(|part| json!({
            "starts": rounded(part.start), "from": rounded(part.from), "volume": part.volume,
        })).collect::<Vec<_>>(),
        "notes": film.notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(points: u32, map: &str, game: &str) -> Value {
        json!({ "points": points, "map": map, "match": game, "highlight": points.to_string(), "demoOnDisk": true })
    }

    #[test]
    fn the_best_comes_last_and_maps_take_turns() {
        let mut all = vec![
            found(100, "de_cache", "a"),
            found(90, "de_dust2", "b"),
            found(89, "de_dust2", "c"),
            found(88, "de_mirage", "d"),
            found(20, "de_nuke", "e"),
        ];
        all.push(json!({ "points": 500, "map": "de_train", "match": "f", "highlight": "gone", "demoOnDisk": false }));
        let picks = choose(&all, 4.0 * CLIP);
        let order = picks
            .iter()
            .map(|pick| pick.highlight.as_str())
            .collect::<Vec<_>>();
        assert_eq!(order, ["90", "88", "89", "100"]);
        assert_eq!(choose(&all, 1000.0).len(), 5);
        assert!(choose(&[], 60.0).is_empty());
    }

    #[test]
    fn a_new_song_takes_over_before_the_old_one_gets_quiet() {
        let clips = (1..=18).collect::<Vec<_>>();
        let chosen = songs(&clips, &[16.0; 18], |_| true);
        assert_eq!(chosen[0].clip, 1);
        assert!(chosen.len() >= 5);
        for pair in chosen.windows(2) {
            let plays = (pair[1].clip - pair[0].clip) as f32 * 16.0;
            let (_, lands, until) = SET
                .iter()
                .find(|(track, lands, _)| *track == pair[0].track && Some(*lands) == pair[0].lands)
                .unwrap();
            assert!(plays <= until - lands + 3.0 + 8.0);
        }
        assert!(songs(&clips, &[16.0; 18], |_| false).is_empty());
    }

    #[test]
    fn songs_stay_where_they_are_when_clips_move() {
        let song = |clip, kill| Song {
            track: "a/b".into(),
            clip,
            lands: Some(9.0),
            kill,
            start: None,
            volume: 1.0,
        };
        let old = Montage {
            id: "m".into(),
            title: String::new(),
            clips: vec![1, 2, 3],
            music: vec![song(1, 2), song(3, 2)],
        };
        let told = |clips: &[usize]| {
            moved(&old, clips)
                .iter()
                .map(|song| (song.clip, song.kill))
                .collect::<Vec<_>>()
        };
        assert_eq!(told(&[2, 1, 3]), [(2, 1), (3, 2)]);
        assert_eq!(told(&[1, 3]), [(1, 2)]);
    }

    #[test]
    fn songs_play_on_from_clip_to_clip() {
        let told =
            r#"{"title":"Best","clips":[1,2],"music":[{"track":"a/b","clip":1,"lands":15.27}]}"#;
        let montage: Montage = serde_json::from_str(told).unwrap();
        assert_eq!((montage.music[0].kill, montage.music[0].volume), (1, 1.0));
        assert_eq!(clip_id("best", 3), "best.3");
    }
}
