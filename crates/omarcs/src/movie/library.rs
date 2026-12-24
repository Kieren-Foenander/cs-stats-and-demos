//! Where movies are kept, and the music they can use.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::montage::{Montage, clip_id};
use super::script::{Music, Script};
use super::set::safe_id;
use crate::{config, serve};

pub fn root() -> PathBuf {
    std::env::var_os("OMARCS_MOVIES")
        .map_or_else(|| config::data_home().join("omarcs/movies"), PathBuf::from)
}

/// Where a movie belongs. Clip 3 of the montage `best` is `best.3`.
fn place(id: &str) -> Result<PathBuf> {
    let clip = id
        .rsplit_once('.')
        .filter(|(_, clip)| !clip.is_empty() && clip.bytes().all(|byte| byte.is_ascii_digit()));
    let whole = clip.map_or(id, |(whole, _)| whole);
    if !safe_id(whole) {
        bail!("there is no movie {id:?}");
    }
    let folder = root().join(whole);
    Ok(clip.map_or(folder.clone(), |(_, clip)| {
        folder.join(format!("clip-{clip}"))
    }))
}

/// The folder of a movie or a montage, which has to exist already.
pub fn folder(id: &str) -> Result<PathBuf> {
    let folder = place(id)?;
    if !["script.json", "montage.json"]
        .iter()
        .any(|name| folder.join(name).is_file())
    {
        bail!("there is no movie {id:?}");
    }
    Ok(folder)
}

pub fn is_montage(id: &str) -> bool {
    place(id).is_ok_and(|folder| folder.join("montage.json").is_file())
}

pub fn open_montage(id: &str) -> Result<Montage> {
    let text = fs::read_to_string(folder(id)?.join("montage.json"))
        .with_context(|| format!("{id} is not a montage"))?;
    serde_json::from_str(&text).with_context(|| format!("the montage {id} cannot be read"))
}

pub fn save_montage(montage: &Montage) -> Result<()> {
    write(
        &place(&montage.id)?.join("montage.json"),
        &serde_json::to_vec_pretty(montage)?,
    )
}

/// Makes room for a new montage and its clips.
pub fn found(mut montage: Montage, clips: &mut [Script]) -> Result<Montage> {
    montage.id = free("montage");
    for (number, script) in montage.clips.iter().zip(clips) {
        script.id = clip_id(&montage.id, *number);
        save_new(script)?;
    }
    save_montage(&montage)?;
    Ok(montage)
}

/// A number that no clip of a montage ever had.
pub fn next_clip(id: &str) -> Result<usize> {
    let taken = fs::read_dir(folder(id)?)?.flatten().filter_map(|entry| {
        let name = entry.file_name().into_string().ok()?;
        name.strip_prefix("clip-")?.parse::<usize>().ok()
    });
    Ok(taken.max().unwrap_or(0) + 1)
}

/// Saves a script under an id nobody has yet.
pub fn save_new(script: &Script) -> Result<()> {
    let folder = place(&script.id)?;
    fs::create_dir_all(&folder)?;
    write(
        &folder.join("script.json"),
        &serde_json::to_vec_pretty(script)?,
    )
}

pub fn open(id: &str) -> Result<Script> {
    let text = fs::read_to_string(folder(id)?.join("script.json"))?;
    serde_json::from_str(&text).with_context(|| format!("the script of {id} cannot be read"))
}

/// Saves a script; one without an id is a new movie.
pub fn save(script: &mut Script) -> Result<()> {
    if script.id.is_empty() {
        script.id = new_id(script);
        return save_new(script);
    }
    write(
        &folder(&script.id)?.join("script.json"),
        &serde_json::to_vec_pretty(script)?,
    )
}

/// Replaces a file in one go, so nobody ever reads half of it.
pub fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    let new = path.with_extension(format!("{}.new", std::process::id()));
    fs::write(&new, bytes).with_context(|| format!("writing {}", new.display()))?;
    fs::rename(&new, path).with_context(|| format!("writing {}", path.display()))
}

fn new_id(script: &Script) -> String {
    let words = [
        script.map.as_str(),
        script.subtitle.split(' ').next().unwrap_or_default(),
    ]
    .join("-")
    .to_lowercase()
    .replace('_', "-");
    let plain = words
        .chars()
        .filter(|letter| letter.is_ascii_alphanumeric() || *letter == '-')
        .collect::<String>();
    let round = script.shots.first().map_or(0, |shot| shot.round);
    free(&format!("{}-round-{round}", plain.trim_matches('-')))
}

/// A name with a number behind it if it is taken.
fn free(base: &str) -> String {
    (1..)
        .map(|number| {
            if number == 1 {
                base.to_owned()
            } else {
                format!("{base}-{number}")
            }
        })
        .find(|id| !root().join(id).exists())
        .expect("numbers do not run out")
}

/// How far a movie is.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Status {
    /// `script`, `making`, `ready` or `failed`.
    pub state: String,
    /// What is happening, in words.
    pub step: String,
    pub progress: f32,
    pub message: String,
    /// Where the finished video is.
    pub video: Option<PathBuf>,
    pub seconds: f32,
    pub draft: bool,
    /// The program making it.
    pub process: Option<u32>,
}

pub fn status(id: &str) -> Status {
    let read = || -> Option<Status> {
        serde_json::from_slice(&fs::read(folder(id).ok()?.join("status.json")).ok()?).ok()
    };
    let mut status = read().unwrap_or_else(|| Status {
        state: "script".into(),
        ..Status::default()
    });
    if status.state == "making" && !status.process.is_some_and(running) {
        status.state = "failed".into();
        status.message = "it stopped before the movie was finished".into();
    }
    status
}

/// Whether a program is still there and still this one.
pub fn running(process: u32) -> bool {
    fs::read(format!("/proc/{process}/cmdline"))
        .is_ok_and(|line| line.windows(6).any(|word| word == b"omarcs"))
}

pub fn set_status(id: &str, status: &Status) -> Result<()> {
    write(
        &folder(id)?.join("status.json"),
        &serde_json::to_vec(status)?,
    )
}

fn since(file: &Path) -> Option<u64> {
    let when = file.metadata().ok()?.modified().ok()?;
    Some(when.duration_since(UNIX_EPOCH).ok()?.as_secs())
}

/// When the script was last changed, in seconds since 1970.
pub fn changed(id: &str) -> u64 {
    let folder = place(id).unwrap_or_default();
    since(&folder.join("script.json"))
        .or_else(|| since(&folder.join("montage.json")))
        .unwrap_or_default()
}

/// When the video was made, if there is one.
pub fn made(id: &str) -> Option<u64> {
    since(&place(id).ok()?.join("movie.mp4"))
}

/// Every montage there is.
pub fn montages() -> Vec<Montage> {
    let entries = fs::read_dir(root()).into_iter().flatten().flatten();
    entries
        .filter_map(|entry| open_montage(&entry.file_name().into_string().ok()?).ok())
        .collect()
}

/// Every movie of one match, newest first.
pub fn all() -> Vec<(Script, Status, u64)> {
    let mut found = fs::read_dir(root())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let id = entry.file_name().into_string().ok()?;
            Some((open(&id).ok()?, status(&id), changed(&id)))
        })
        .collect::<Vec<_>>();
    found.sort_by_key(|(.., when)| std::cmp::Reverse(*when));
    found
}

/// A piece of music that has been listened to.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Tune {
    #[serde(skip)]
    pub file: PathBuf,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub bpm: f32,
    #[serde(default)]
    pub beats: Vec<f32>,
    /// Where it opens up, in seconds.
    #[serde(default)]
    pub drops: Vec<f32>,
    /// The biggest of them.
    #[serde(default)]
    pub best: Option<f32>,
}

fn music_root() -> PathBuf {
    serve::asset_root().join("music")
}

/// Has the website's tool look for music in the game or in a file.
fn take(wanted: &[&str]) -> Result<()> {
    serve::music_tool(&serve::web_root(), &serve::asset_root(), wanted)
}

/// Finds a track: a piece of one of the game's music kits or a file.
pub fn tune(track: &str) -> Result<Tune> {
    let own = Path::new(track);
    if own.is_absolute() {
        if !own.is_file() {
            bail!("there is no file {track}");
        }
        let known = music_root().join("own").join(format!("{}.json", key(own)?));
        if !known.is_file() {
            fs::create_dir_all(music_root().join("own"))?;
            take(&["--own", track, &known.to_string_lossy()])
                .with_context(|| format!("listening to {track}"))?;
        }
        let mut tune = read_tune(&known)?;
        tune.file = own.to_path_buf();
        return Ok(tune);
    }
    let Some((kit, piece)) = track
        .split_once('/')
        .filter(|(kit, piece)| serve::music_kit(kit) && serve::music_kit(piece))
    else {
        bail!("{track:?} is neither a file nor a piece of a music kit");
    };
    let base = music_root().join(kit).join(piece);
    if !music_root().join(kit).join("kit.json").is_file() {
        take(&[kit]).with_context(|| format!("taking {kit} out of the game"))?;
    }
    // Nothing is known of the beats of the short ones.
    let mut tune = read_tune(&base.with_extension("json")).unwrap_or_default();
    tune.file = ["ogg", "mp3", "wav"]
        .iter()
        .map(|kind| base.with_extension(kind))
        .find(|file| file.is_file())
        .ok_or_else(|| anyhow!("{kit} has no {piece}"))?;
    Ok(tune)
}

fn read_tune(path: &Path) -> Result<Tune> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

/// Names what was learned about somebody's own file, until the file changes.
fn key(file: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let about = file.metadata()?;
    let mut hash = Sha256::new();
    hash.update(file.as_os_str().as_encoded_bytes());
    hash.update(about.len().to_le_bytes());
    if let Ok(since) = about.modified()?.duration_since(UNIX_EPOCH) {
        hash.update(since.as_secs().to_le_bytes());
    }
    Ok(hash
        .finalize()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// The second of a track that the last kill belongs on: its last drop, as the
/// movie already begins with the biggest.
pub fn drop(music: &Music) -> Option<f32> {
    let tune = tune(&music.track).ok()?;
    tune.drops.last().copied().or(tune.best)
}

/// The piece for a movie nobody chose music for.
pub fn favourite() -> Option<String> {
    let track = music().ok()?["recommended"][0]["track"]
        .as_str()?
        .to_owned();
    tune(&track).is_ok().then_some(track)
}

pub fn music() -> Result<Value> {
    let path = music_root().join("music.json");
    if !path.is_file() {
        take(&[])?;
    }
    let bytes = fs::read(&path)?;
    Ok(serde_json::from_slice(&bytes)?)
}
