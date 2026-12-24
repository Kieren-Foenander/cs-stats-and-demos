//! What the website's pages ask about one match. The local server gives these
//! answers, and so does the public website from inside the visitor's browser.

use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use crate::duels::{self, Timeline};
use crate::insights::MatchInsights;
use crate::loaded::LoadedMatch;

/// The longest range of ticks to give at once.
const MAX_RANGE: i32 = 64 * 240;

pub enum Answer {
    Json(Value),
    Bytes(Vec<u8>),
}

/// `what` is the rest of the address after the match.
pub fn about(loaded: &LoadedMatch, what: &[&str], query: &str) -> Result<Answer> {
    let facts = &loaded.facts;
    match what {
        ["duels"] => Ok(Answer::Json(duels(loaded))),
        ["ticks"] => ticks(loaded, query).map(Answer::Bytes),
        ["walls", between] => walls(loaded, between).map(Answer::Bytes),
        ["replay"] => Ok(Answer::Json(facts.replay.overview(facts, loaded.player))),
        ["replay", round] => {
            let round = round
                .parse::<usize>()
                .ok()
                .and_then(|number| facts.rounds.get(number.checked_sub(1)?))
                .with_context(|| format!("no round {round}"))?;
            Ok(Answer::Json(facts.replay.round(
                facts,
                round,
                loaded.mesh.as_ref(),
            )))
        }
        _ => bail!("there is nothing about {}", what.join("/")),
    }
}

fn duels(loaded: &LoadedMatch) -> Value {
    let facts = &loaded.facts;
    let timeline = Timeline::new(&facts.ticks);
    let duels = duels::calculate(facts, &timeline, loaded.player, loaded.mesh.as_ref());
    json!({
        "map": facts.map,
        "player": loaded.player.0.to_string(),
        "geometry": loaded.mesh.is_some(),
        "players": facts.players.iter().map(|player| json!({
            "steamId": player.steam_id.0.to_string(),
            "name": player.name,
        })).collect::<Vec<_>>(),
        "weapons": facts.ticks.weapon_names(),
        "rounds": facts.rounds,
        "duels": duels,
    })
}

/// How much walls muffle sounds, one byte each. `between` is base64 of where every
/// sound is and who hears it: six whole numbers of two bytes.
fn walls(loaded: &LoadedMatch, between: &str) -> Result<Vec<u8>> {
    let places = BASE64_URL_SAFE_NO_PAD
        .decode(between)
        .context("cannot read the places")?;
    Ok(places
        .chunks_exact(12)
        .map(|place| {
            let value = |index: usize| {
                f32::from(i16::from_le_bytes([place[index * 2], place[index * 2 + 1]]))
            };
            let [source, ear] = [0, 3].map(|first| [0, 1, 2].map(|axis| value(first + axis)));
            loaded
                .mesh
                .as_ref()
                .map_or(0.0, |mesh| mesh.muffled(source, ear))
        })
        .map(|share| (share * 255.0) as u8)
        .collect())
}

/// Player state for a tick range: per tick, per player in `players` order,
/// x y z pitch yaw duck (f32), health and side (u8), index in `weapons` (u16).
fn ticks(loaded: &LoadedMatch, query: &str) -> Result<Vec<u8>> {
    let number = |name: &str| {
        query
            .split('&')
            .filter_map(|pair| pair.split_once('='))
            .find(|(key, _)| *key == name)
            .and_then(|(_, value)| value.parse::<i32>().ok())
            .ok_or_else(|| anyhow!("missing {name}"))
    };
    let (from, to) = (number("from")?, number("to")?);
    if to < from || to.saturating_sub(from) > MAX_RANGE {
        bail!("tick range is empty or too long");
    }
    let facts = &loaded.facts;
    let timeline = Timeline::new(&facts.ticks);
    let mut bytes = Vec::with_capacity((to - from + 1) as usize * facts.players.len() * 28);
    for tick in from..=to {
        for player in &facts.players {
            let Some(row) = timeline.row(player.steam_id, tick) else {
                bytes.extend([0; 28]);
                continue;
            };
            let ticks = &facts.ticks;
            let origin = ticks.origin(row);
            for value in [
                origin[0],
                origin[1],
                origin[2],
                ticks.pitch(row),
                ticks.yaw(row),
                ticks.duck_amount(row),
            ] {
                bytes.extend(value.to_le_bytes());
            }
            bytes.extend([
                ticks.health(row).clamp(0, 255) as u8,
                duels::side_number(ticks.side(row)),
            ]);
            bytes.extend((ticks.weapon_index(row) as u16).to_le_bytes());
        }
    }
    Ok(bytes)
}

/// A Match Report as the list of matches shows it: only the headline numbers.
pub fn headline(mut report: Value, insights: Option<&MatchInsights>) -> Value {
    let highlights = highlights(&report, insights);
    if let Some(report) = report.as_object_mut() {
        for heavy in ["sprays", "path"] {
            report.remove(heavy);
        }
        report.insert("highlights".into(), highlights);
        if let Some(insights) = insights {
            report.insert("rank".into(), json!(insights.rank));
        }
    }
    report
}

/// The best moments of a match as a list shows them: when, how many kills and
/// with what. Guns are only known for a Demo that has been analysed.
pub fn highlights(report: &Value, insights: Option<&MatchInsights>) -> Value {
    let light = |found: &Value| {
        let ticks = found["killTicks"].as_array().cloned().unwrap_or_default();
        let kills = insights.map(|insights| {
            ticks
                .iter()
                .map(|tick| {
                    insights
                        .kills
                        .iter()
                        .find(|kill| {
                            json!(kill.tick) == *tick
                                && kill
                                    .killer
                                    .as_ref()
                                    .is_some_and(|killer| killer.seat == insights.owner)
                        })
                        .map(|kill| json!({ "weapon": kill.weapon, "headshot": kill.headshot }))
                })
                .collect::<Vec<_>>()
        });
        let round = insights.and_then(|insights| {
            let number = found["round"].as_u64()? as usize;
            insights.rounds.iter().find(|round| round.number == number)
        });
        json!({
            "id": found["id"],
            "round": found["round"],
            "labels": found["labels"],
            "kills": found["kills"],
            "score": found["score"],
            "startTick": found["startTick"],
            "endTick": found["endTick"],
            "killTicks": ticks,
            "with": kills,
            "side": round.map(|round| round.side),
            "won": round.map(|round| round.winner == round.side),
        })
    };
    report["highlights"]
        .as_array()
        .into_iter()
        .flatten()
        .map(light)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_gets_highlights_without_their_weight() {
        let report = json!({ "highlights": [{
            "id": "7-1-9", "round": 7, "kills": 2, "score": 40, "labels": ["Quick double kill"],
            "startTick": 1, "endTick": 9, "killTicks": [3, 5], "tickRate": 64,
        }] });
        let light = highlights(&report, None);
        assert_eq!(light[0]["killTicks"], json!([3, 5]));
        assert_eq!(light[0]["with"], Value::Null);
        assert_eq!(light[0].get("tickRate"), None);
        assert_eq!(highlights(&json!({}), None), json!([]));
    }
}
