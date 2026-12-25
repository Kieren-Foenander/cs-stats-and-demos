//! Lets an AI agent look for highlights and make movies of them: the Model
//! Context Protocol over standard input and output, one message a line. On the
//! website the page passes the messages on, and answers itself what has to do
//! with pictures.

use std::collections::{HashMap, HashSet};
#[cfg(not(target_family = "wasm"))]
use std::io::{self, BufRead, Write};
#[cfg(not(target_family = "wasm"))]
use std::sync::atomic::AtomicU64;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
#[cfg(not(target_family = "wasm"))]
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[cfg(not(target_family = "wasm"))]
use super::render;
use super::script::{Look, Music, Script};
use super::set::{RATE, Set};
use super::{Order, cut, highlights, keep, library, montage, web, write_script};
use crate::loaded::{self, LoadedMatch};
use crate::match_facts::{PlayerId, Side};
use crate::replay::BombMoment;

/// Versions of the protocol in which everything used here is the same.
const VERSIONS: [&str; 4] = ["2025-06-18", "2025-03-26", "2024-11-05", "2025-11-25"];
/// Agents give up on a call that takes too long, so waiting is done in turns.
const LONGEST_WAIT: u64 = 50;

/// Where everything happens, which is not the same place for everybody.
#[cfg(not(target_family = "wasm"))]
const PLACE: &str = "\
CS Stats & Demos keeps the user's CS2 matches and films movies of them from the Demo files, on this computer. \
The user is the hero of their matches.";
#[cfg(target_family = "wasm")]
const PLACE: &str = "\
CS Stats & Demos reads the user's CS2 Demo files and films movies of them, all of it in the tab of their browser where \
CS Stats & Demos is open. The user is the hero of their matches. Only matches they added on the page are there: if there are \
too few, ask them to add more Demos. The tab has to stay open, and it films fastest while it can be seen, so tell \
the user before you start. On a fast graphics card a minute of video takes about ten minutes, and as a draft two or \
three, so suggest a montage of one or two minutes unless the user wants more. Finished videos are on the Movies page there, ready to be saved. Where the text below \
says a file or a path of the user, that is not possible here: use music from list_music. The user can add songs of their \
own on the Movies page: before you write a montage, ask once whether they want to, and mention that NoCopyrightSounds \
(ncs.io) has songs that are free for videos if they are credited. If they added some, list_music has them under `yours`; \
use those. If they have none or do not mind, choose from the game's music yourself.";

const GUIDE: &str = "To make a frag movie:
1. find_highlights lists the best rounds. Take the `match` and `highlight` ids from there.
2. get_round has the ticks of everything that happened. Read it and find the story before anything else: who was \
left, how much time there was, where the bomb was, why the hero did what they did.
3. make_movie writes a complete movie about one or more highlights of a match: a list of shots. It does not film yet.
4. look_at_movie shows stills of the shots. Always look, and judge like a film editor: is the person or the \
kill in the picture, is it varied, does anything block the view?
5. edit_movie changes what does not serve the story.
6. render_movie films it in the background; movie_status with `wait` tells when it is ready and where the \
video is. Rendering takes minutes, so look at stills first, and tell the user the path of the video.

To make a montage of many highlights, such as five minutes of the user's best:
1. make_montage with `minutes`, or with `highlights` you picked yourself from find_highlights; a clip lasts about 16 \
seconds, so 18 make five minutes. Without `songs` it gets music that fits. It answers with the clips, when each one \
and every kill comes, and what plays.
2. Every clip is a movie of its own with the id `<montage>.<number>`: use look_at_movie on every single one, and \
edit_movie, just as with other movies. Look at all of them before filming; a montage is as good as its worst clip. \
Replace shots that show nothing, and take out clips that stay weak.
3. edit_montage changes the order, the songs, and adds clips.
4. render_movie with the id of the montage, first with `draft`. Only clips that changed are filmed again.
Some calls take longer than an agent may wait; they answer with `working`, a number for wait_for.

What makes a montage good:
- Choose for variety: different maps, guns and kinds of kills next to each other, AWP between rifles, a pistol ace, a \
wallbang. Three great kills beat a messy four. Never the same match twice in a row.
- Begin with something explosive that needs no build-up, end with the very best one, and give that one the most time. \
Clutches with a clock on the walls are the slow burn between fast ones; never two of those after another.
- Music never stops and never gets quiet by accident. Songs follow each other best at the same tempo; list_music has \
the beats a minute and the drops. A new song begins together with a clip, and `lands` puts its drop on a kill of it, \
so the change feels like it was meant. Let songs play: people hear every change, and too many of them sound like a radio \
somebody keeps retuning. One song is right for up to three minutes, two for five. A breakdown in the middle is not a \
reason to change, but a chance for a slower clip.
- One quiet passage is worth a lot: put the single most beautiful shot there, alone, such as a no-scope or a flick, \
right before the next drop.
- One title, at the very start. No \"3K\" or \"4K\" on clips: one after another they only count. ACE stays, \"1 vs 3\" too.
- No fades between clips: cut on the beat, with a flash or a whip.

What makes every movie good:
- Music drives it from the first second to the last and never stops. Cuts and kills land on its beat; `sync` does \
that. Pick a track that is full and loud, not a sparse one, and put its biggest drop on the hardest kill.
- Every shot is somebody doing something. Cut out whatever is not; never speed through it.
- Let the pictures speak. No explaining: no names, distances, or what the bomb does. The only words are the \
title at the start, \"1 vs 2\" as a punch when the hero is alone, each word on a beat, and a word such as ACE that \
lands with the bullet of the last kill.
- Show each kill out of the hero's eyes, whole: finding them, aiming, hitting. Then for a second where it hit, at 0.3 \
or slower. Between kills go outside: low, close, moving, with a whip into the next one.
- If the hero had to wait for the last one, build it up: cut on the beat between the hero and whoever is coming, each \
shot shorter than the one before, with `clock: wall` so that the time runs out on the walls around them. The music \
builds under it and drops on the kill.
- Show enemies from outside (follow, tripod), not out of their eyes: nobody knows whose arms those are.
- 25 to 45 seconds for one round. Show briefly how it ended.

Times: a Demo has 64 ticks a second. A shot shows `from` to `to` of a round at `speed` (0.3 is slow \
motion); `ramps` change the speed inside a shot. Shots of 0.7 to 2.5 seconds of film work best.

Cameras (`camera.kind`):
- eyes {who}: what someone saw. `who` is \"hero\", a name or a SteamID64.
- follow {who, angle, distance, height, drift, fov}: moves with someone. Angle 0 is in front of them, 90 to \
their left, 180 behind; metres; drift is how many degrees it goes round them.
- tripod {who, angle, distance, height, aim, fov, push}: stands still and turns after them; aim is how many metres \
above the ground it points; push slides it so many metres nearer.
- duel {near, far}: past one person onto another; with xray on `far` it also works through walls.
- bullet {tick}: rides along with the bullet of the kill at that tick. Not for a kill through a wall.
- descend {who, height}: from high above the map down to someone; needs open sky.
- path {points:[{tick, at:[x,y,z], pitch, yaw, roll, fov, focus, open}]}: exact, in game units.
Whatever is left out is chosen by trying what is free at that place on the map, so leave numbers out unless a \
still showed that they need changing. To let a camera be chosen again, set it with only its kind and who.

More for a shot:
- clock: the time the round has left. wall paints it on a wall or the floor of the map, in its light, with people \
walking in front of it, and picks a camera that has such a wall; big stands behind the hero; small is at the top.
- xray: someone whose shape glows through walls, red once they are dead.
- zoom: seen with the hero's eyes, how many times closer the picture rushes at the target with a kill. Use 3 or 4, \
with xray on the victim, when they are far away or behind smoke, also through a scope, which comes down with the shot. Or \
nobody will see the kill happen.
- caption: {text, small, style, at}; style is title, punch (lands hard) or corner; `at` is the tick it appears at.
- music: {at, track, start, lands, volume, muffle, fade}: what the music does from tick `at` on. volume 0 is \
silence; `start` jumps to a second of the track; `lands` has that second fall on `at` and plays up to it; muffle \
takes away everything above so many hertz.
- sounds: [{kind, from, to, volume}]; kind is heartbeat, ticking, riser, boom or drone. Use them sparingly: steps and \
the keypad of the bomb say more. loud: how loud the game is, 1.5 for quiet steps.
- enter: cut, whip, flash or fade.

look: {grade: game|warm|cold|noir, blur, bars (2.39 for cinema bars), crosshair, killFeed, losses}. \
music of the movie: {track: \"kit/piece\" from list_music or the absolute path of an audio file, start, volume, sync}.";

pub type Loaded = Arc<LoadedMatch>;

/// Work that takes longer than an agent waits for an answer, by number.
type Later = HashMap<u64, mpsc::Receiver<Result<Value>>>;

#[derive(Default)]
struct Server {
    /// The match last worked on; reading one takes seconds.
    loaded: Mutex<Option<(String, Loaded)>>,
    later: Mutex<Later>,
    #[cfg(not(target_family = "wasm"))]
    count: AtomicU64,
}

/// What a tool answers with.
enum Answer {
    Facts(Value),
    /// A JPEG and words about it.
    #[cfg(not(target_family = "wasm"))]
    Picture(Vec<u8>, String),
}

#[cfg(not(target_family = "wasm"))]
pub fn run() -> Result<u8> {
    let server = Arc::new(Server::default());
    let mut working = Vec::new();
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let message = match serde_json::from_str::<Value>(&line) {
            Ok(message) => message,
            Err(problem) => {
                say(&failure(
                    &Value::Null,
                    -32700,
                    &format!("not JSON: {problem}"),
                ))?;
                continue;
            }
        };
        // Something without an id is news that wants no answer.
        let Some(id) = message.get("id").filter(|id| !id.is_null()).cloned() else {
            continue;
        };
        if message["method"] == "tools/call" {
            // Pictures take a while; other questions get their answers meanwhile.
            let server = Arc::clone(&server);
            working.retain(|work: &thread::JoinHandle<()>| !work.is_finished());
            working.push(thread::spawn(move || {
                let _ = say(&server.answer(&id, &message));
            }));
        } else {
            say(&server.answer(&id, &message))?;
        }
    }
    for work in working {
        let _ = work.join();
    }
    Ok(0)
}

#[cfg(not(target_family = "wasm"))]
fn say(message: &Value) -> Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{message}")?;
    Ok(out.flush()?)
}

#[cfg(target_family = "wasm")]
thread_local! {
    static SERVER: Server = Server::default();
}

/// Answers a message that the page passes on.
#[cfg(target_family = "wasm")]
pub fn answer(message: &Value) -> Value {
    SERVER.with(|server| server.answer(&message["id"], message))
}

/// A match to film, which is often the one an agent has just worked on.
#[cfg(target_family = "wasm")]
pub fn open(id: &str) -> Result<Loaded> {
    SERVER.with(|server| server.load(id))
}

fn success(id: &Value, result: &Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn failure(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

impl Server {
    fn answer(&self, id: &Value, message: &Value) -> Value {
        let params = &message["params"];
        match message["method"].as_str().unwrap_or_default() {
            "initialize" => {
                let version = params["protocolVersion"]
                    .as_str()
                    .filter(|version| VERSIONS.contains(version))
                    .unwrap_or(VERSIONS[0]);
                success(
                    id,
                    &json!({
                        "protocolVersion": version,
                        "capabilities": { "tools": {} },
                        "serverInfo": { "name": "cs-stats-and-demos", "title": "CS Stats & Demos", "version": env!("CARGO_PKG_VERSION") },
                        "instructions": format!("{PLACE}\n\n{GUIDE}"),
                    }),
                )
            }
            "ping" => success(id, &json!({})),
            "tools/list" => success(id, &json!({ "tools": tools() })),
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or_default();
                let given = params
                    .get("arguments")
                    .cloned()
                    .filter(|given| !given.is_null())
                    .unwrap_or_else(|| json!({}));
                let result = match self.call(name, given) {
                    Ok(Answer::Facts(facts)) => {
                        json!({ "content": [{ "type": "text", "text": facts.to_string() }] })
                    }
                    #[cfg(not(target_family = "wasm"))]
                    Ok(Answer::Picture(picture, words)) => {
                        use base64::Engine;
                        let picture = base64::engine::general_purpose::STANDARD.encode(picture);
                        json!({ "content": [
                            { "type": "image", "data": picture, "mimeType": "image/jpeg" },
                            { "type": "text", "text": words },
                        ] })
                    }
                    // The agent reads these and tries something else.
                    Err(problem) => {
                        json!({ "content": [{ "type": "text", "text": format!("{problem:#}") }], "isError": true })
                    }
                };
                success(id, &result)
            }
            other => failure(id, -32601, &format!("there is no method {other:?}")),
        }
    }

    fn load(&self, id: &str) -> Result<Loaded> {
        let mut kept = self.loaded.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((known, loaded)) = kept.as_ref()
            && known == id
        {
            return Ok(Arc::clone(loaded));
        }
        let loaded = Arc::new(LoadedMatch::open(id)?);
        *kept = Some((id.to_owned(), Arc::clone(&loaded)));
        Ok(loaded)
    }

    /// On the website it is the page that does not keep an agent waiting.
    #[cfg(target_family = "wasm")]
    fn slowly(&self, work: impl FnOnce() -> Result<Value>) -> Result<Value> {
        work()
    }

    /// Does something that may take minutes, and answers with it or with the
    /// number to ask for it by.
    #[cfg(not(target_family = "wasm"))]
    fn slowly(&self, work: impl FnOnce() -> Result<Value> + Send + 'static) -> Result<Value> {
        let number = self
            .count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        let (tell, told) = mpsc::channel();
        thread::spawn(move || {
            let _ = tell.send(work());
        });
        self.wait_for(number, told, LONGEST_WAIT)
    }

    fn wait_for(
        &self,
        number: u64,
        told: mpsc::Receiver<Result<Value>>,
        seconds: u64,
    ) -> Result<Value> {
        match told.recv_timeout(Duration::from_secs(seconds)) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Disconnected) => bail!("that went wrong; try it again"),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.later
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert(number, told);
                Ok(json!({
                    "working": number,
                    "next": "This is not finished yet. Call wait_for with this number.",
                }))
            }
        }
    }

    fn call(&self, name: &str, given: Value) -> Result<Answer> {
        Ok(Answer::Facts(match name {
            "list_matches" => list_matches(&read(given)?)?,
            "find_highlights" => {
                let wish: FindHighlights = read(given)?;
                let found = highlights(
                    wish.map.as_deref(),
                    wish.match_id.as_deref(),
                    wish.min_kills.unwrap_or(3),
                    wish.limit.unwrap_or(15).min(100),
                )?;
                json!({ "highlights": found })
            }
            "get_round" => {
                let wish: GetRound = read(given)?;
                round(&*self.load(&wish.match_id)?, wish.round)?
            }
            "make_movie" => {
                let wish: MakeMovie = read(given)?;
                let loaded = self.load(&wish.match_id)?;
                let made = write_script(
                    &Order {
                        match_id: wish.match_id,
                        highlights: wish.highlights,
                        title: wish.title,
                        music: wish.music,
                        look: wish.look.unwrap_or_default(),
                    },
                    &loaded,
                )?;
                about(&made)
            }
            "make_montage" => {
                let wish: MakeMontage = read(given)?;
                self.slowly(move || {
                    let picks = if wish.highlights.is_empty() {
                        let found = highlights(wish.map.as_deref(), None, 2, 400)?;
                        montage::choose(&found, wish.minutes.unwrap_or(2.0).clamp(0.2, 15.0) * 60.0)
                    } else {
                        wish.highlights
                    };
                    let look = wish.look.unwrap_or_default();
                    montage::write(wish.title, &picks, wish.songs, &look)
                        .and_then(|film| montage::told(&film))
                })?
            }
            "edit_montage" => {
                let edit: montage::Edit = read(given)?;
                self.slowly(move || montage::change(edit).and_then(|film| montage::told(&film)))?
            }
            "wait_for" => {
                let number = read::<WaitFor>(given)?.working;
                let told = self
                    .later
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&number)
                    .with_context(|| format!("nothing with the number {number} is being done"))?;
                self.wait_for(number, told, LONGEST_WAIT)?
            }
            "get_movie" => {
                let id = read::<Named>(given)?.id;
                if library::is_montage(&id) {
                    return Ok(Answer::Facts(self.slowly(move || {
                        let montage = library::open_montage(&id)?;
                        montage::known(&montage)
                            .map_or_else(|| montage::told(&montage::plan(&montage)?), Ok)
                    })?));
                }
                let script = library::open(&id)?;
                about(&cut::plan(&script, &*self.load(&script.match_id)?)?)
            }
            "edit_movie" => {
                let edit: EditMovie = read(given)?;
                let script = edited(&library::open(&edit.id)?, edit)?;
                let loaded = self.load(&script.match_id)?;
                about(&keep(script, &loaded)?)
            }
            #[cfg(not(target_family = "wasm"))]
            "look_at_movie" => return self.look(&read(given)?),
            #[cfg(not(target_family = "wasm"))]
            "render_movie" => {
                let wish: Render = read(given)?;
                render::start(&wish.id, wish.draft)?;
                status(&wish.id, 0)?
            }
            #[cfg(not(target_family = "wasm"))]
            "movie_status" => {
                let wish: Wait = read(given)?;
                status(&wish.id, wish.wait.min(LONGEST_WAIT))?
            }
            "list_movies" => web::list()?["movies"].take(),
            "list_music" => list_music(&library::music()?),
            _ => bail!("there is no tool {name:?}"),
        }))
    }

    #[cfg(not(target_family = "wasm"))]
    fn look(&self, wish: &LookAt) -> Result<Answer> {
        let script = library::open(&wish.id)?;
        let count = script.shots.len();
        if let Some(shot) = wish.shots.iter().find(|shot| !(1..=count).contains(*shot)) {
            bail!("there is no shot {shot}; the movie has {count}");
        }
        let each = wish.each.unwrap_or(2).clamp(1, 6);
        let sheet = render::make(
            &wish.id,
            render::Job::Stills {
                shots: wish.shots.clone(),
                each,
            },
            Some(&*self.load(&script.match_id)?),
        )?;
        Ok(Answer::Picture(
            std::fs::read(&sheet)?,
            "Each picture is marked with the number of its shot and its time in the movie. \
             The last picture of a shot with a kill is just after the kill."
                .into(),
        ))
    }
}

fn read<T: serde::de::DeserializeOwned>(given: Value) -> Result<T> {
    serde_json::from_value(given).context("that is not how this tool is used")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListMatches {
    map: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FindHighlights {
    map: Option<String>,
    #[serde(rename = "match")]
    match_id: Option<String>,
    min_kills: Option<usize>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GetRound {
    #[serde(rename = "match")]
    match_id: String,
    round: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MakeMovie {
    #[serde(rename = "match")]
    match_id: String,
    #[serde(default)]
    highlights: Vec<String>,
    title: Option<String>,
    music: Option<Music>,
    look: Option<Look>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MakeMontage {
    #[serde(default)]
    highlights: Vec<montage::Pick>,
    minutes: Option<f32>,
    map: Option<String>,
    title: Option<String>,
    songs: Option<Vec<montage::Song>>,
    look: Option<Look>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WaitFor {
    working: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Named {
    id: String,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct EditMovie {
    id: String,
    /// Fields of the script to replace.
    set: Map<String, Value>,
    changes: Vec<Change>,
}

/// A change to the list of shots. Numbers are those of before any change.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    Change {
        shot: usize,
        set: Map<String, Value>,
    },
    Add {
        after: usize,
        shot: Value,
    },
    Remove {
        shot: usize,
    },
}

#[cfg(not(target_family = "wasm"))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LookAt {
    id: String,
    #[serde(default)]
    shots: Vec<usize>,
    each: Option<usize>,
}

#[cfg(not(target_family = "wasm"))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Render {
    id: String,
    #[serde(default)]
    draft: bool,
}

#[cfg(not(target_family = "wasm"))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wait {
    id: String,
    #[serde(default)]
    wait: u64,
}

fn list_matches(wish: &ListMatches) -> Result<Value> {
    let matches = loaded::reports()?;
    let found = matches
        .iter()
        .filter(|report| {
            wish.map.as_deref().is_none_or(|map| {
                report["map"]
                    .as_str()
                    .is_some_and(|name| name.contains(map))
            })
        })
        .take(wish.limit.unwrap_or(20).min(200))
        .map(|report| {
            let stats = &report["stats"];
            let rounds = report["highlights"].as_array().map_or(0, Vec::len);
            json!({
                "match": report["id"],
                "map": report["map"],
                "playedAt": report["playedAt"],
                "score": format!("{}:{}", stats["roundsFor"], stats["roundsAgainst"]),
                "kills": stats["kills"],
                "deaths": stats["deaths"],
                "highlights": rounds,
                "demoOnDisk": loaded::can_open(report),
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({ "matches": found }))
}

#[cfg(not(target_family = "wasm"))]
const NOTE: &str = "forMontages carry a film for long, the best first: `lands` is the drop, `until` where it gets quiet. \
An audio file of the user works as well: give its absolute path as the track.";
#[cfg(target_family = "wasm")]
const NOTE: &str = "`yours` are songs the user added; if there are any, use them. forMontages are pieces of the game that \
carry a film for long, the best first: `lands` is the drop, `until` where it gets quiet.";

/// The long pieces of every kit; the short ones are too short for a movie.
fn list_music(all: &Value) -> Value {
    let kits = all["kits"].as_array().into_iter().flatten();
    let tracks = kits
        .filter_map(|kit| {
            let seconds = kit["pieces"]["mainmenu"].as_f64()?;
            let name = kit["kit"].as_str()?;
            Some(json!({ "track": format!("{name}/mainmenu"), "name": kit["name"], "seconds": seconds.round() }))
        })
        .collect::<Vec<_>>();
    json!({
        "yours": all["yours"],
        "recommended": all["recommended"],
        "forMontages": montage::suited(),
        "tracks": tracks,
        "note": NOTE,
    })
}

/// What happened in a round, in order, for writing shots about it.
fn round(loaded: &LoadedMatch, number: usize) -> Result<Value> {
    let facts = &loaded.facts;
    let fact = number
        .checked_sub(1)
        .and_then(|index| facts.rounds.get(index))
        .with_context(|| format!("the match has rounds 1 to {}", facts.rounds.len()))?;
    let name = |player: Option<PlayerId>| {
        facts
            .players
            .iter()
            .find(|fact| Some(fact.steam_id) == player)
            .map(|fact| fact.name.as_str())
    };
    let start = fact.freeze_end_tick.unwrap_or(fact.start_tick);
    let within = |tick: i32| (fact.start_tick..=fact.official_end_tick).contains(&tick);
    let mut events = Vec::new();
    for kill in facts.kills.iter().filter(|kill| within(kill.tick)) {
        events.push((
            kill.tick,
            json!({
                "tick": kill.tick, "what": "kill", "by": name(kill.attacker), "bySide": kill.attacker_side,
                "victim": name(kill.victim), "weapon": kill.weapon, "headshot": kill.headshot,
                "throughSmoke": kill.through_smoke, "throughWall": kill.through_wall, "noScope": kill.no_scope,
                "byHero": kill.attacker == Some(loaded.player), "ofHero": kill.victim == Some(loaded.player),
            }),
        ));
    }
    for event in facts
        .replay
        .bomb_events
        .iter()
        .filter(|event| within(event.tick))
    {
        let what = match event.moment {
            BombMoment::PlantStarted => "starts to plant",
            BombMoment::Planted => "planted the bomb",
            BombMoment::DefuseStarted => "starts to defuse",
            BombMoment::DefuseStopped => "stops defusing",
            BombMoment::Defused => "defused the bomb",
            BombMoment::Exploded => "the bomb exploded",
            // Everyone starts with what they were given.
            BombMoment::PickedUp | BombMoment::Dropped if event.tick <= start => continue,
            BombMoment::PickedUp => "picks up the bomb",
            BombMoment::Dropped => "drops the bomb",
        };
        events.push((
            event.tick,
            json!({ "tick": event.tick, "what": what, "by": name(event.player) }),
        ));
    }
    events.sort_by_key(|(tick, _)| *tick);
    let planted = facts
        .replay
        .bomb_events
        .iter()
        .find(|event| within(event.tick) && event.moment == BombMoment::Planted)
        .map(|event| event.tick);
    let set = Set::new(facts, loaded.player, None);
    for (tick, event) in &mut events {
        let lost = |side: Side| {
            let kills = facts.kills.iter();
            kills
                .filter(|kill| kill.victim_side == side && within(kill.tick) && kill.tick <= *tick)
                .count()
        };
        // What makes the difference between a kill and a story.
        event["alive"] = json!({
            "t": 5_usize.saturating_sub(lost(Side::Terrorist)),
            "ct": 5_usize.saturating_sub(lost(Side::CounterTerrorist)),
        });
        event["heroHealth"] = json!(set.health(loaded.player, *tick).unwrap_or(0));
        let left = |from: i32, seconds: i32| {
            let left = f64::from(seconds) - f64::from(*tick - from) / f64::from(RATE);
            (left.max(0.0) * 10.0).round() / 10.0
        };
        match planted.filter(|at| at < tick) {
            Some(at) => event["bombSecondsLeft"] = json!(left(at, 40)),
            None => event["clockSecondsLeft"] = json!(left(start, 115)),
        }
    }
    let side = facts
        .kills
        .iter()
        .filter(|kill| within(kill.tick))
        .find_map(|kill| {
            if kill.attacker == Some(loaded.player) {
                Some(kill.attacker_side)
            } else if kill.victim == Some(loaded.player) {
                Some(kill.victim_side)
            } else {
                None
            }
        })
        .unwrap_or(Side::Unknown);
    Ok(json!({
        "round": number, "map": facts.map, "from": start, "to": fact.official_end_tick, "ticksPerSecond": 64,
        "hero": name(Some(loaded.player)), "heroSide": side, "winner": fact.winner, "endedBy": fact.reason,
        "events": events.into_iter().map(|(_, event)| event).collect::<Vec<_>>(),
    }))
}

fn about(made: &cut::Cut) -> Value {
    json!({ "id": made.script.id, "script": made.script, "film": cut::describe(made) })
}

/// Lays new fields over old ones; null takes one away.
fn lay_over(old: &mut Value, new: Map<String, Value>) -> Result<()> {
    let fields = old.as_object_mut().context("that cannot be changed")?;
    for (name, value) in new {
        if value.is_null() {
            fields.remove(&name);
        } else {
            fields.insert(name, value);
        }
    }
    Ok(())
}

fn edited(script: &Script, edit: EditMovie) -> Result<Script> {
    let mut whole = serde_json::to_value(script)?;
    if edit.set.contains_key("id") || edit.set.contains_key("matchId") {
        bail!("the id and the match of a movie stay the same; make another movie instead");
    }
    lay_over(&mut whole, edit.set)?;
    if !edit.changes.is_empty() {
        let shots = whole["shots"].as_array().context("shots must be a list")?;
        whole["shots"] = Value::Array(changed(shots, edit.changes)?);
    }
    let script: Script = serde_json::from_value(whole).context("the movie would not make sense")?;
    if script.shots.is_empty() {
        bail!("a movie needs at least one shot");
    }
    Ok(script)
}

fn changed(shots: &[Value], changes: Vec<Change>) -> Result<Vec<Value>> {
    let there = |number: usize, least: usize| {
        if number < least || number > shots.len() {
            bail!("there is no shot {number}; the movie has {}", shots.len());
        }
        Ok(())
    };
    let mut old = shots.to_vec();
    let mut added: Vec<Vec<Value>> = vec![Vec::new(); shots.len() + 1];
    let mut removed = HashSet::new();
    for change in changes {
        match change {
            Change::Change { shot, set } => {
                there(shot, 1)?;
                lay_over(&mut old[shot - 1], set)?;
            }
            Change::Add { after, shot } => {
                there(after, 0)?;
                added[after].push(shot);
            }
            Change::Remove { shot } => {
                there(shot, 1)?;
                removed.insert(shot);
            }
        }
    }
    let mut new = std::mem::take(&mut added[0]);
    for (index, shot) in old.into_iter().enumerate() {
        if !removed.contains(&(index + 1)) {
            new.push(shot);
        }
        new.append(&mut added[index + 1]);
    }
    Ok(new)
}

/// How far a movie is, after waiting for it to be finished for a while.
#[cfg(not(target_family = "wasm"))]
fn status(id: &str, wait: u64) -> Result<Value> {
    use std::time::Instant;

    library::folder(id)?;
    let until = Instant::now() + Duration::from_secs(wait);
    loop {
        let status = library::status(id);
        if status.state != "making" || Instant::now() >= until {
            return Ok(json!({ "id": id, "status": status }));
        }
        thread::sleep(Duration::from_millis(500));
    }
}

fn tools() -> Value {
    let id = json!({ "type": "string", "description": "Id of a movie, from make_movie or list_movies, of a montage, or of a clip of one such as montage.3" });
    let match_id = json!({ "type": "string", "description": "Id of a match, from list_matches or find_highlights" });
    let map =
        json!({ "type": "string", "description": "Only this map, such as cache or de_mirage" });
    let look = json!({ "type": "object", "description": "{grade: game|warm|cold|noir, blur: 0-1, bars: 0 or 2.39, crosshair: bool, killFeed: bool, losses: bool (teammates lost, in the same corner)}" });
    let music = json!({
        "type": "object",
        "description": "Music that cuts and kills are timed to",
        "properties": {
            "track": { "type": "string", "description": "kit/piece from list_music, the absolute path of an audio file, or none for no music; left out, a piece from the game is chosen" },
            "start": { "type": "number", "description": "Seconds into the track where the movie starts; left out, the drop lands on a kill" },
            "volume": { "type": "number", "description": "1 is normal" },
            "sync": { "type": "boolean", "description": "Move cuts and kills onto the beat" },
        },
        "required": ["track"],
    });
    let pick = json!({
        "type": "object",
        "properties": { "match": match_id, "highlight": { "type": "string", "description": "From find_highlights" } },
        "required": ["match", "highlight"],
    });
    let songs = json!({
        "type": "array",
        "description": "Every song plays from its clip until the next one begins. Chosen if left out.",
        "items": {
            "type": "object",
            "properties": {
                "track": { "type": "string", "description": "kit/piece from list_music, or the absolute path of an audio file" },
                "clip": { "type": "integer", "description": "The number of the clip it begins with; they count from 1" },
                "lands": { "type": "number", "description": "The second of the track, such as its drop, that falls on a kill of that clip" },
                "kill": { "type": "integer", "description": "Which kill of the clip that is; 1 if left out" },
                "start": { "type": "number", "description": "Instead of lands: the second of the track the clip begins with" },
                "volume": { "type": "number", "description": "1 is normal" },
            },
            "required": ["track", "clip"],
        },
    });
    let tool = |name: &str,
                title: &str,
                about: &str,
                reads: bool,
                properties: Value,
                required: &[&str]| {
        json!({
            "name": name, "title": title, "description": about,
            "inputSchema": { "type": "object", "properties": properties, "required": required, "additionalProperties": false },
            "annotations": { "readOnlyHint": reads, "destructiveHint": false, "openWorldHint": false },
        })
    };
    json!([
        tool(
            "list_matches",
            "List matches",
            "The user's CS2 matches, newest first.",
            true,
            json!({ "map": map, "limit": { "type": "integer", "description": "20 if left out" } }),
            &[]
        ),
        tool(
            "find_highlights",
            "Find highlights",
            "The user's best rounds over all matches, best first: aces, clutches, multi-kills, wallbangs and so on. Highlights whose Demo is not on disk cannot be filmed.",
            true,
            json!({ "map": map, "match": match_id, "minKills": { "type": "integer", "description": "3 if left out" }, "limit": { "type": "integer", "description": "15 if left out" } }),
            &[]
        ),
        tool(
            "get_round",
            "Read a round",
            "Every kill and what happened to the bomb in a round, with ticks, how much time was left, who was alive after it and the hero's health, for finding the story and writing shots about it.",
            true,
            json!({ "match": match_id, "round": { "type": "integer", "minimum": 1 } }),
            &["match", "round"]
        ),
        tool(
            "make_movie",
            "Write a movie",
            "Writes a movie about highlights of one match, as a list of shots. Does not film it yet: look_at_movie shows stills, render_movie makes the video.",
            false,
            json!({
                "match": match_id,
                "highlights": { "type": "array", "items": { "type": "string" }, "description": "Ids of highlights; the best of the match if left out" },
                "title": { "type": "string", "description": "The user's name if left out" }, "music": music, "look": look,
            }),
            &["match"]
        ),
        tool(
            "make_montage",
            "Write a montage",
            "Writes a montage of highlights from any number of matches on music that never stops. Every clip is a movie `<id>.<number>` that look_at_movie, get_movie and edit_movie work on. Does not film it yet.",
            false,
            json!({
                "highlights": { "type": "array", "items": pick, "description": "In order; chosen by `minutes` if left out" },
                "minutes": { "type": "number", "description": "How long it should be when the highlights are chosen for you; 2 if left out" },
                "map": map, "title": { "type": "string", "description": "The user's name if left out" }, "songs": songs, "look": look,
            }),
            &[]
        ),
        tool(
            "edit_montage",
            "Change a montage",
            "Changes the order of the clips, the songs, or adds clips. To change what is in a clip use edit_movie with its id.",
            false,
            json!({
                "id": id, "songs": songs,
                "order": { "type": "array", "items": { "type": "integer" }, "description": "Numbers of all clips that stay, in their new order. Without `songs` the music stays as it is and only the clips under it move. The one that was last has the ending, so keep it last or change its closing shots." },
                "add": { "type": "array", "items": pick, "description": "More highlights; they go before the last clip and get the next free numbers" },
            }),
            &["id"]
        ),
        tool(
            "wait_for",
            "Wait for an answer",
            "Waits for something that answered with `working`, up to 50 seconds at a time.",
            true,
            json!({ "working": { "type": "integer" } }),
            &["working"]
        ),
        tool(
            "get_movie",
            "Read a movie or a montage",
            "The script of a movie, and when each shot and kill happens in the film; for a montage its clips and songs.",
            true,
            json!({ "id": id }),
            &["id"]
        ),
        tool(
            "edit_movie",
            "Change a movie",
            "Changes the script of a movie. Answers with the new one, or says what is wrong with it.",
            false,
            json!({
                "id": id,
                "set": { "type": "object", "description": "Fields of the whole movie to replace: title, subtitle, size, fps, look, music, or shots for all of them at once. Null takes one away." },
                "changes": {
                    "type": "array",
                    "description": "Changes to single shots. Shots are counted from 1, as they were before any of these changes.",
                    "items": { "oneOf": [
                        { "type": "object", "description": "Replaces fields of a shot, such as camera, from, to, speed, caption, clock, music; null takes one away", "properties": { "change": { "type": "object", "properties": { "shot": { "type": "integer" }, "set": { "type": "object" } }, "required": ["shot", "set"] } }, "required": ["change"] },
                        { "type": "object", "description": "Puts a new shot after another; 0 is before the first", "properties": { "add": { "type": "object", "properties": { "after": { "type": "integer" }, "shot": { "type": "object", "description": "{round, from, to, camera: {kind, who, …}, speed, ramps: [{from, to, speed}], enter, caption, clock, xray, zoom, music, sounds, loud, note}" } }, "required": ["after", "shot"] } }, "required": ["add"] },
                        { "type": "object", "properties": { "remove": { "type": "object", "properties": { "shot": { "type": "integer" } }, "required": ["shot"] } }, "required": ["remove"] },
                    ] },
                },
            }),
            &["id"]
        ),
        tool(
            "look_at_movie",
            "Look at a movie",
            "Draws stills of the shots and answers with a picture. Takes about a minute for a whole movie, less for a few shots, which also come out larger.",
            true,
            json!({ "id": id, "shots": { "type": "array", "items": { "type": "integer" }, "description": "Numbers of shots, counted from 1; all if left out" }, "each": { "type": "integer", "description": "Stills of each shot, 1 to 6; 2 if left out" } }),
            &["id"]
        ),
        tool(
            "render_movie",
            "Film a movie",
            "Starts making the video of a movie or a whole montage in the background. A draft has half the size and half the frames and takes a fraction of the time. Of a montage only the clips that changed are filmed again.",
            false,
            json!({ "id": id, "draft": { "type": "boolean" } }),
            &["id"]
        ),
        tool(
            "movie_status",
            "How far a movie is",
            "Whether a movie is being filmed, how far it is, and where the finished video is.",
            true,
            json!({ "id": id, "wait": { "type": "integer", "description": "Seconds to wait for it to be finished, up to 50" } }),
            &["id"]
        ),
        tool(
            "list_movies",
            "List movies",
            "The movies there are, newest first.",
            true,
            json!({}),
            &[]
        ),
        tool(
            "list_music",
            "List music",
            "Music from the game that movies can use, with a few that suit frag movies best.",
            true,
            json!({}),
            &[]
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server() -> Server {
        Server::default()
    }

    #[test]
    fn introduces_itself_and_lists_its_tools() {
        let hello = server().answer(
            &json!(1),
            &json!({ "method": "initialize", "params": { "protocolVersion": "2025-03-26" } }),
        );
        assert_eq!(hello["result"]["protocolVersion"], "2025-03-26");
        let list = server().answer(&json!("a"), &json!({ "method": "tools/list" }));
        assert_eq!(list["id"], "a");
        assert!(
            list["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .all(|tool| tool["inputSchema"]["type"] == "object")
        );
    }

    #[test]
    fn problems_with_a_tool_go_to_the_agent() {
        let call = |name: &str, given: Value| {
            server().answer(
                &json!(1),
                &json!({ "method": "tools/call", "params": { "name": name, "arguments": given } }),
            )
        };
        for answer in [
            call("dance", json!({})),
            call("get_round", json!({ "round": "seven" })),
            call("get_movie", json!({ "id": "../../etc" })),
        ] {
            assert_eq!(answer["result"]["isError"], true, "{answer}");
        }
        let unknown = server().answer(&json!(1), &json!({ "method": "resources/list" }));
        assert_eq!(unknown["error"]["code"], -32601);
    }

    #[test]
    fn changes_count_shots_as_they_were() {
        let shots = [
            json!({ "n": 1, "a": 1 }),
            json!({ "n": 2 }),
            json!({ "n": 3 }),
        ];
        let changes = serde_json::from_value(json!([
            { "remove": { "shot": 1 } },
            { "add": { "after": 2, "shot": { "n": 9 } } },
            { "add": { "after": 0, "shot": { "n": 0 } } },
            { "change": { "shot": 3, "set": { "n": 4, "b": 1 } } },
        ]))
        .unwrap();
        assert_eq!(
            changed(&shots, changes).unwrap(),
            [
                json!({ "n": 0 }),
                json!({ "n": 2 }),
                json!({ "n": 9 }),
                json!({ "n": 4, "b": 1 })
            ]
        );
        let missing = serde_json::from_value(json!([{ "remove": { "shot": 4 } }])).unwrap();
        assert!(changed(&shots, missing).is_err());
    }
}
