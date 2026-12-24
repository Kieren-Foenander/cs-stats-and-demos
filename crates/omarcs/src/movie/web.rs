//! Movies and highlights for the website.

use std::path::PathBuf;

use anyhow::{Context, Result};
use serde_json::{Value, json};

use super::montage::{Montage, clip_id};
#[cfg(not(target_family = "wasm"))]
use super::{
    Order, highlights as find, order, render,
    script::{Look, Music},
};
use super::{files, library};

pub fn folder(id: &str) -> Result<PathBuf> {
    library::folder(id)
}

#[cfg(not(target_family = "wasm"))]
fn field(query: &str, name: &str) -> Option<String> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| {
            value
                .replace("%2F", "/")
                .replace("%2f", "/")
                .replace("%20", " ")
        })
        .filter(|value| !value.is_empty())
}

#[cfg(not(target_family = "wasm"))]
pub fn highlights(query: &str) -> Result<Value> {
    let least = field(query, "kills")
        .and_then(|kills| kills.parse().ok())
        .unwrap_or(3);
    let most = field(query, "limit")
        .and_then(|limit| limit.parse().ok())
        .unwrap_or(24);
    Ok(json!({ "highlights": find(None, None, least, most)? }))
}

pub fn list() -> Result<Value> {
    let mut movies = library::all()
        .into_iter()
        .map(|(script, status, when)| card(&script, &status, when))
        .chain(library::montages().iter().filter_map(|it| of(it).ok()))
        .collect::<Vec<_>>();
    movies.sort_by_key(|movie| std::cmp::Reverse(movie["changed"].as_u64()));
    Ok(json!({ "movies": movies, "music": library::music().ok() }))
}

fn card(script: &super::script::Script, status: &library::Status, when: u64) -> Value {
    json!({
        "id": script.id, "title": script.title, "subtitle": script.subtitle, "map": script.map,
        "matchId": script.match_id, "round": script.shots.first().map(|shot| shot.round),
        "shots": script.shots.len(), "changed": when, "status": status,
        "poster": folder(&script.id).is_ok_and(|folder| files::exists(&folder.join("poster.jpg"))),
        "ready": folder(&script.id).is_ok_and(|folder| files::exists(&folder.join("movie.mp4"))),
        "made": library::made(&script.id),
    })
}

/// A montage as a movie among others, with the map of its best clip, the last.
fn of(montage: &Montage) -> Result<Value> {
    let best = montage.clips.last().context("the montage has no clips")?;
    let id = &montage.id;
    let script = library::open(&clip_id(id, *best))?;
    let mut about = card(&script, &library::status(id), library::changed(id));
    about["id"] = json!(id);
    about["title"] = json!(montage.title);
    about["subtitle"] = json!(format!("Montage of {} highlights", montage.clips.len()));
    about["clips"] = json!(montage.clips.len());
    for (what, file) in [("poster", "poster.jpg"), ("ready", "movie.mp4")] {
        about[what] = json!(files::exists(&folder(id)?.join(file)));
    }
    about["made"] = json!(library::made(id));
    Ok(about)
}

pub fn one(id: &str) -> Result<Value> {
    if library::is_montage(id) {
        let montage = library::open_montage(id)?;
        let mut about = of(&montage)?;
        about["clips"] = montage
            .clips
            .iter()
            .map(|clip| {
                let clip = clip_id(id, *clip);
                let script = library::open(&clip)?;
                Ok(card(
                    &script,
                    &library::status(&clip),
                    library::changed(&clip),
                ))
            })
            .collect::<Result<Vec<_>>>()?
            .into();
        return Ok(about);
    }
    let script = library::open(id)?;
    let mut about = card(&script, &library::status(id), library::changed(id));
    about["script"] = json!(script);
    Ok(about)
}

/// `make?match=…&highlight=…&music=…` writes a script and films it;
/// `<id>/render` films one that is there.
#[cfg(not(target_family = "wasm"))]
pub fn act(what: &[&str], query: &str, _body: &[u8]) -> Result<Value> {
    match what {
        ["make"] => {
            let made = order(&Order {
                match_id: field(query, "match").context("which match?")?,
                highlights: field(query, "highlight").into_iter().collect(),
                title: field(query, "title"),
                music: field(query, "music").map(Music::of),
                look: Look::default(),
            })?;
            render::start(&made.script.id, false)?;
            one(&made.script.id)
        }
        [id, "render"] => {
            render::start(id, field(query, "draft").is_some())?;
            one(id)
        }
        _ => anyhow::bail!("there is no such action"),
    }
}
