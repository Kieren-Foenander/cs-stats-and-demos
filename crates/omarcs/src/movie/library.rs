//! Where movies are kept, and the music they can use.

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use super::files;
use super::montage::{Montage, clip_id};
use super::script::{Music, Script};
use super::set::safe_id;
#[cfg(target_family = "wasm")]
pub use hosted::{keep_song, music, own, remove_song, tune};
#[cfg(not(target_family = "wasm"))]
pub use installed::{music, own, tune};

#[cfg(not(target_family = "wasm"))]
pub fn root() -> PathBuf {
    std::env::var_os("OMARCS_MOVIES").map_or_else(
        || crate::config::data_home().join("omarcs/movies"),
        PathBuf::from,
    )
}

#[cfg(target_family = "wasm")]
pub fn root() -> PathBuf {
    PathBuf::from("movies")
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
        .any(|name| files::exists(&folder.join(name)))
    {
        bail!("there is no movie {id:?}");
    }
    Ok(folder)
}

pub fn is_montage(id: &str) -> bool {
    place(id).is_ok_and(|folder| files::exists(&folder.join("montage.json")))
}

pub fn open_montage(id: &str) -> Result<Montage> {
    let text = files::read(&folder(id)?.join("montage.json"))
        .with_context(|| format!("{id} is not a montage"))?;
    serde_json::from_slice(&text).with_context(|| format!("the montage {id} cannot be read"))
}

pub fn save_montage(montage: &Montage) -> Result<()> {
    files::write(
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
    let names = files::names(&folder(id)?);
    let taken = names
        .iter()
        .filter_map(|name| name.strip_prefix("clip-")?.parse::<usize>().ok());
    Ok(taken.max().unwrap_or(0) + 1)
}

/// Saves a script under an id nobody has yet.
pub fn save_new(script: &Script) -> Result<()> {
    files::write(
        &place(&script.id)?.join("script.json"),
        &serde_json::to_vec_pretty(script)?,
    )
}

pub fn open(id: &str) -> Result<Script> {
    let text = files::read(&folder(id)?.join("script.json"))?;
    serde_json::from_slice(&text).with_context(|| format!("the script of {id} cannot be read"))
}

/// Saves a script; one without an id is a new movie.
pub fn save(script: &mut Script) -> Result<()> {
    if script.id.is_empty() {
        script.id = new_id(script);
        return save_new(script);
    }
    files::write(
        &folder(&script.id)?.join("script.json"),
        &serde_json::to_vec_pretty(script)?,
    )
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
        .find(|id| !files::exists(&root().join(id)))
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
        serde_json::from_slice(&files::read(&folder(id).ok()?.join("status.json")).ok()?).ok()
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
#[cfg(not(target_family = "wasm"))]
pub fn running(process: u32) -> bool {
    let line = || std::fs::read(format!("/proc/{process}/cmdline")).unwrap_or_default();
    let mut known = line();
    // One that has only just been started has no name yet, nor has one that is over.
    for _ in 0..5 {
        if !known.is_empty() || !std::path::Path::new(&format!("/proc/{process}")).exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
        known = line();
    }
    known.windows(6).any(|word| word == b"omarcs")
}

/// Nothing films on when the page is gone; it says so itself.
#[cfg(target_family = "wasm")]
pub fn running(_: u32) -> bool {
    true
}

pub fn set_status(id: &str, status: &Status) -> Result<()> {
    files::write(
        &folder(id)?.join("status.json"),
        &serde_json::to_vec(status)?,
    )
}

/// When the script was last changed, in seconds since 1970.
pub fn changed(id: &str) -> u64 {
    let folder = place(id).unwrap_or_default();
    files::changed(&folder.join("script.json"))
        .or_else(|| files::changed(&folder.join("montage.json")))
        .unwrap_or_default()
}

/// When the video was made, if there is one.
pub fn made(id: &str) -> Option<u64> {
    files::changed(&place(id).ok()?.join("movie.mp4"))
}

/// Every montage there is.
pub fn montages() -> Vec<Montage> {
    files::names(&root())
        .iter()
        .filter_map(|id| open_montage(id).ok())
        .collect()
}

/// Every movie of one match, newest first.
pub fn all() -> Vec<(Script, Status, u64)> {
    let mut found = files::names(&root())
        .into_iter()
        .filter_map(|id| Some((open(&id).ok()?, status(&id), changed(&id))))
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
    /// Where it gets quiet for good, if that is known.
    #[serde(default)]
    pub until: Option<f32>,
}

/// The second of a track that the last kill belongs on: its last drop, as the
/// movie already begins with the biggest.
pub fn drop(music: &Music) -> Option<f32> {
    let tune = tune(&music.track).ok()?;
    tune.drops.last().copied().or(tune.best)
}

/// The piece for a movie nobody chose music for.
pub fn favourite() -> Option<String> {
    if let Some((track, _)) = own().into_iter().next() {
        return Some(track);
    }
    let track = music().ok()?["recommended"][0]["track"]
        .as_str()?
        .to_owned();
    tune(&track).is_ok().then_some(track)
}

/// The music of the game on this computer, and files of the user.
#[cfg(not(target_family = "wasm"))]
mod installed {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::UNIX_EPOCH;

    use anyhow::{Context, Result, anyhow, bail};
    use serde_json::Value;

    use super::Tune;
    use crate::serve;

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
        // Goes up with HEARD in web/tools/music.mjs.
        hash.update([2]);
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

    /// Files are named by their path here, so nobody has to add them first.
    pub fn own() -> Vec<(String, Tune)> {
        Vec::new()
    }

    pub fn music() -> Result<Value> {
        let path = music_root().join("music.json");
        if !path.is_file() {
            take(&[])?;
        }
        let bytes = fs::read(&path)?;
        Ok(serde_json::from_slice(&bytes)?)
    }
}

/// The music in the CS2 of whoever is on the website, and songs they added.
/// What is known of the beats of the game's comes with the website; the page
/// listens to theirs. The music itself stays where it is.
#[cfg(target_family = "wasm")]
mod hosted {
    use std::path::PathBuf;
    use std::sync::LazyLock;

    use anyhow::{Context, Result, bail};
    use serde::Deserialize;
    use serde_json::{Value, json};

    use super::Tune;
    use crate::movie::{files, set::safe_id};

    /// What the tracks of the visitor start with.
    const OWN: &str = "own/";
    /// Where it is written what was heard in them.
    const SONGS: &str = "songs";

    #[derive(Deserialize)]
    struct Known {
        track: String,
        #[serde(flatten)]
        tune: Tune,
        seconds: f32,
        /// What it is like, for those that suit a movie of a single round.
        mood: Option<String>,
    }

    /// Made by web/tools/tunes.mjs, the best first.
    static TUNES: LazyLock<Vec<Known>> = LazyLock::new(|| {
        serde_json::from_str(include_str!("tunes.json")).expect("web/tools/tunes.mjs writes them")
    });

    fn song(id: &str) -> Result<PathBuf> {
        if !safe_id(id) {
            bail!("there is no song {id:?}");
        }
        Ok(PathBuf::from(SONGS).join(format!("{id}.json")))
    }

    fn heard(id: &str) -> Result<Known> {
        let text = files::read(&song(id)?)
            .with_context(|| format!("the user has no song {id:?} here any more"))?;
        Ok(serde_json::from_slice(&text)?)
    }

    /// Takes a song the page has listened to.
    pub fn keep_song(id: &str, about: &Value) -> Result<()> {
        let mut about = about.clone();
        about["track"] = json!(format!("{OWN}{id}"));
        serde_json::from_value::<Known>(about.clone())?;
        files::write(&song(id)?, &serde_json::to_vec(&about)?)
    }

    pub fn remove_song(id: &str) -> Result<()> {
        files::remove(&song(id)?);
        Ok(())
    }

    fn songs() -> Vec<Known> {
        // Their ids are in the order in which they were added.
        files::names(&PathBuf::from(SONGS))
            .iter()
            .filter_map(|name| heard(name.strip_suffix(".json")?).ok())
            .collect()
    }

    /// The songs the visitor added, in that order.
    pub fn own() -> Vec<(String, Tune)> {
        songs()
            .into_iter()
            .map(|known| (known.track, known.tune))
            .collect()
    }

    pub fn tune(track: &str) -> Result<Tune> {
        if let Some(id) = track.strip_prefix(OWN) {
            return Ok(Tune {
                file: PathBuf::from(track),
                ..heard(id)?.tune
            });
        }
        let known = TUNES
            .iter()
            .find(|known| known.track == track)
            .with_context(|| {
                format!("{track:?} is not among the music there is here; see list_music")
            })?;
        Ok(Tune {
            file: PathBuf::from(track),
            ..known.tune.clone()
        })
    }

    pub fn music() -> Result<Value> {
        let about = |known: &Known| {
            json!({
                "track": known.track, "name": known.tune.name, "bpm": known.tune.bpm.round(),
                "seconds": known.seconds.round(), "mood": known.mood, "drops": known.tune.drops,
                "best": known.tune.best, "until": known.tune.until,
            })
        };
        let yours = songs().iter().map(about).collect::<Vec<_>>();
        let all = TUNES.iter().map(about);
        let (recommended, others): (Vec<_>, Vec<_>) = all.partition(|tune| !tune["mood"].is_null());
        Ok(json!({ "yours": yours, "recommended": recommended, "tracks": others }))
    }
}
