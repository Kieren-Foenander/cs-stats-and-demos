//! Frag movies: from a Highlight to a list of shots, and from there to video.
//!
//! A `Script` says what to show: pieces of rounds, how fast, and where the
//! camera is in words such as "follow the player from the front". It is plain
//! JSON, so people and agents can write one or change what `direct` came up
//! with. `cut` turns it into a `Reel`, which has the moment and the camera of
//! every single frame. The website draws those, `render` makes a video of it.

pub mod cut;
pub mod direct;
pub mod files;
pub mod library;
pub mod mcp;
pub mod montage;
#[cfg(not(target_family = "wasm"))]
pub mod render;
pub mod rig;
pub mod script;
pub mod set;
pub mod timing;
pub mod wall;
pub mod web;

use anyhow::{Context, Result, bail};
#[cfg(not(target_family = "wasm"))]
use clap::Subcommand;
use serde_json::{Value, json};

use crate::highlights::Highlight;
use crate::loaded::{self, LoadedMatch};
use script::{Look, Music, Script};

#[cfg(not(target_family = "wasm"))]
#[derive(Subcommand)]
pub enum Action {
    /// List the best highlights of all matches.
    Highlights {
        #[arg(long)]
        map: Option<String>,
        /// Kills it takes at least.
        #[arg(long, default_value_t = 3)]
        kills: usize,
    },
    /// Write a movie about one or more highlights of a match.
    New {
        match_id: String,
        /// The highlights by id; the best one if left out.
        highlights: Vec<String>,
        #[arg(long)]
        title: Option<String>,
        /// `kit/piece` from the game, an audio file, or `none`.
        #[arg(long)]
        music: Option<String>,
    },
    /// Write a montage of highlights from any number of matches.
    Montage {
        /// The highlights in order, each as MATCH/HIGHLIGHT.
        #[arg(required = true)]
        highlights: Vec<String>,
        #[arg(long)]
        title: Option<String>,
        /// A song as CLIP=TRACK@SECOND: from that clip on, with that second of
        /// the track on the first kill of it. Chosen if left out.
        #[arg(long)]
        song: Vec<String>,
    },
    /// Print the script of a movie and what its shots come to.
    Show { id: String },
    /// Draw one picture with stills of every shot.
    Look {
        id: String,
        /// Only these shots, counted from 1, drawn larger.
        #[arg(long = "shot", value_delimiter = ',')]
        shots: Vec<usize>,
        /// How many pictures of each shot.
        #[arg(long, default_value_t = 2)]
        each: usize,
    },
    /// Make the video.
    Render {
        id: String,
        /// Half the size and half the frames, in a fraction of the time.
        #[arg(long)]
        draft: bool,
    },
    /// List the movies there are.
    List,
}

#[cfg(not(target_family = "wasm"))]
pub fn run(action: Action) -> Result<u8> {
    let print = |value: &Value| -> Result<()> {
        println!("{}", serde_json::to_string_pretty(value)?);
        Ok(())
    };
    match action {
        Action::Highlights { map, kills } => {
            print(&json!(highlights(map.as_deref(), None, kills, 30)?))?
        }
        Action::New {
            match_id,
            highlights,
            title,
            music,
        } => {
            let made = order(&Order {
                match_id,
                highlights,
                title,
                music: music.map(Music::of),
                look: Look::default(),
            })?;
            print(&json!({ "id": made.script.id, "movie": cut::describe(&made) }))?;
        }
        Action::Montage {
            highlights,
            title,
            song,
        } => {
            let picks = highlights
                .iter()
                .map(|pick| {
                    let (match_id, highlight) = pick
                        .split_once('/')
                        .with_context(|| format!("{pick} is not MATCH/HIGHLIGHT"))?;
                    Ok(montage::Pick {
                        match_id: match_id.into(),
                        highlight: highlight.into(),
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            let songs = song
                .iter()
                .map(|song| {
                    a_song(song).with_context(|| format!("{song} is not CLIP=TRACK@SECOND"))
                })
                .collect::<Result<Vec<_>>>()?;
            let songs = (!songs.is_empty()).then_some(songs);
            let film = montage::write(title, &picks, songs, &Look::default())?;
            print(&montage::about(&film))?;
        }
        Action::Show { id } if library::is_montage(&id) => {
            let montage = library::open_montage(&id)?;
            let known = montage::known(&montage);
            print(&known.map_or_else(|| montage::told(&montage::plan(&montage)?), Ok)?)?;
        }
        Action::Show { id } => {
            let script = library::open(&id)?;
            let cut = cut::plan(&script, &LoadedMatch::open(&script.match_id)?)?;
            print(&json!({ "script": script, "movie": cut::describe(&cut) }))?;
        }
        Action::Look { id, shots, each } => println!(
            "{}",
            render::make(&id, render::Job::Stills { shots, each }, None)?.display()
        ),
        Action::Render { id, draft } => {
            println!(
                "{}",
                render::make(&id, render::Job::Video { draft }, None)?.display()
            );
        }
        Action::List => print(&web::list()?)?,
    }
    Ok(0)
}

#[cfg(not(target_family = "wasm"))]
fn a_song(told: &str) -> Option<montage::Song> {
    let (clip, rest) = told.split_once('=')?;
    let (track, lands) = rest.rsplit_once('@')?;
    Some(montage::Song {
        track: track.into(),
        clip: clip.parse().ok()?,
        lands: Some(lands.parse().ok()?),
        kill: 1,
        start: None,
        volume: 1.0,
    })
}

/// What a new movie should be about.
pub struct Order {
    pub match_id: String,
    /// Ids of highlights; the best one of the match if empty.
    pub highlights: Vec<String>,
    pub title: Option<String>,
    pub music: Option<Music>,
    pub look: Look,
}

/// Writes a movie and saves its script.
pub fn order(order: &Order) -> Result<cut::Cut> {
    let loaded = LoadedMatch::open(&order.match_id)?;
    write_script(order, &loaded)
}

pub fn write_script(order: &Order, loaded: &LoadedMatch) -> Result<cut::Cut> {
    let all = crate::highlights::detect(&loaded.facts, loaded.player);
    let mut chosen = order
        .highlights
        .iter()
        .map(|id| {
            all.iter()
                .find(|highlight| highlight.id == *id)
                .with_context(|| format!("the match has no highlight {id}"))
        })
        .collect::<Result<Vec<&Highlight>>>()?;
    if chosen.is_empty() {
        chosen.extend(all.first());
    }
    if chosen.is_empty() {
        bail!("there are no highlights in that match");
    }
    chosen.sort_by_key(|highlight| highlight.start_tick);
    let music = match &order.music {
        Some(music) if music.track == "none" => None,
        Some(music) => Some(music.clone()),
        None => library::favourite().map(Music::of),
    };
    let set = set::Set::new(&loaded.facts, loaded.player, loaded.mesh.as_ref());
    let script = direct::direct(
        &set,
        &order.match_id,
        &chosen,
        direct::Wish {
            title: order.title.clone(),
            drop: music.as_ref().and_then(library::drop),
            music,
            look: order.look.clone(),
            place: direct::Place::Alone,
        },
    )?;
    keep(script, loaded)
}

/// Checks a script by cutting it, and saves it as it was filmed.
pub fn keep(script: Script, loaded: &LoadedMatch) -> Result<cut::Cut> {
    let mut made = cut::plan(&script, loaded)?;
    library::save(&mut made.script)?;
    made.reel.id.clone_from(&made.script.id);
    Ok(made)
}

/// The best highlights of stored matches, without reading any Demo.
pub fn highlights(
    map: Option<&str>,
    match_id: Option<&str>,
    least: usize,
    most: usize,
) -> Result<Vec<Value>> {
    let reports = match match_id {
        Some(id) => vec![loaded::report(id)?],
        None => loaded::reports()?,
    };
    let mut found = reports
        .iter()
        .filter(|report| map.is_none_or(|map| report["map"].as_str().is_some_and(|name| name.contains(map))))
        .flat_map(|report| {
            let there = loaded::can_open(report);
            report["highlights"].as_array().into_iter().flatten().map(move |highlight| {
                json!({
                    "highlight": highlight["id"],
                    "match": report["id"],
                    "map": report["map"],
                    "playedAt": report["playedAt"],
                    "score": format!("{}:{}", report["stats"]["roundsFor"], report["stats"]["roundsAgainst"]),
                    "round": highlight["round"],
                    "labels": highlight["labels"],
                    "with": highlight["with"],
                    "kills": highlight["kills"],
                    "killTicks": highlight["killTicks"],
                    "startTick": highlight["startTick"],
                    "endTick": highlight["endTick"],
                    "points": highlight["score"],
                    "demoOnDisk": there,
                })
            })
        })
        .filter(|found| found["kills"].as_u64().unwrap_or(0) as usize >= least)
        .collect::<Vec<_>>();
    // Reports come newest first, and sorting keeps that among equals.
    found.sort_by_key(|found| std::cmp::Reverse(found["points"].as_u64()));
    found.truncate(most);
    Ok(found)
}
