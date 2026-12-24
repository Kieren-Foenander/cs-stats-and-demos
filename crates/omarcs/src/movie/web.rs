//! Movies and highlights for the website.

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use super::library;
use super::render;
use super::script::{Look, Music};
use super::{Order, highlights as find, order};

pub fn folder(id: &str) -> Result<PathBuf> {
    library::folder(id)
}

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
    let movies = library::all()
        .into_iter()
        .map(|(script, status, when)| card(&script, &status, when))
        .collect::<Vec<_>>();
    Ok(json!({ "movies": movies, "music": library::music().ok() }))
}

fn card(script: &super::script::Script, status: &library::Status, when: u64) -> Value {
    json!({
        "id": script.id, "title": script.title, "subtitle": script.subtitle, "map": script.map,
        "matchId": script.match_id, "round": script.shots.first().map(|shot| shot.round),
        "shots": script.shots.len(), "changed": when, "status": status,
        "poster": folder(&script.id).is_ok_and(|folder| folder.join("poster.jpg").is_file()),
        "ready": folder(&script.id).is_ok_and(|folder| folder.join("movie.mp4").is_file()),
        "made": library::made(&script.id),
    })
}

pub fn one(id: &str) -> Result<Value> {
    let script = library::open(id)?;
    let mut about = card(&script, &library::status(id), library::changed(id));
    about["script"] = json!(script);
    Ok(about)
}

/// `make?match=…&highlight=…&music=…` writes a script and films it;
/// `<id>/render` films one that is there.
pub fn act(what: &[&str], query: &str, _body: &[u8]) -> Result<Value> {
    match what {
        ["make"] => {
            let made = order(&Order {
                match_id: field(query, "match").context("which match?")?,
                highlights: field(query, "highlight").into_iter().collect(),
                title: field(query, "title"),
                music: field(query, "music").map(|track| Music {
                    track,
                    start: None,
                    volume: 1.0,
                    sync: true,
                }),
                look: Look::default(),
            })?;
            render::start(&made.script.id, false)?;
            one(&made.script.id)
        }
        [id, "render"] => {
            render::start(id, field(query, "draft").is_some())?;
            one(id)
        }
        _ => bail!("there is no such action"),
    }
}
