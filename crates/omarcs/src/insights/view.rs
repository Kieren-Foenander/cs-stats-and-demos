//! Insights as the website asks for them: one match in full, or the player's
//! own part of every match together. Both come with round odds filled in.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde_json::{Value, json};

use super::odds::Odds;
use super::rounds::{RoundInsight, State};
use super::{Kill, MatchInsights, Seat};
use crate::match_facts::Side;

/// What a kill did to the round, seen by the side that lost a player.
struct Swing {
    before: f64,
    after: f64,
    /// Rounds that were seen in the same situation before the kill.
    seen: u32,
    /// Won back by a trade.
    back: f64,
}

fn swing(odds: &Odds, round: &RoundInsight, kill: &Kill, kills: &[Kill]) -> Option<Swing> {
    let states = |kill: &Kill| -> Option<(State, State)> {
        let after = kill.state?;
        Some((round.states[after.checked_sub(1)?], round.states[after]))
    };
    let side = kill.victim.side;
    let (before, after) = states(kill)?;
    let before = odds.of(&before, side);
    // Situations are counted apart, so now and then chance rates the one with
    // a player less higher. Losing a player is never a gain.
    let after = odds.of(&after, side).win.min(before.win);
    let back = kill
        .traded
        .and_then(|trade| {
            let trade = kills.iter().find(|other| {
                other.tick == trade.tick
                    && other
                        .killer
                        .as_ref()
                        .is_some_and(|killer| killer.seat == trade.by)
            })?;
            let (before, after) = states(trade)?;
            Some(odds.of(&after, side).win - odds.of(&before, side).win)
        })
        .unwrap_or(0.0);
    Some(Swing {
        before: before.win,
        after,
        seen: before.rounds,
        back,
    })
}

fn short(chance: f64) -> f64 {
    (chance * 1000.0).round() / 1000.0
}

fn kill_json(odds: &Odds, insights: &MatchInsights, kill: &Kill) -> Value {
    let mut value = json!(kill);
    let round = &insights.rounds[kill.round - 1];
    if let Some(swing) = swing(odds, round, kill, &insights.kills) {
        value["before"] = json!(short(swing.before));
        value["after"] = json!(short(swing.after));
        value["seen"] = json!(swing.seen);
        value["back"] = json!(short(swing.back));
    }
    value
}

/// How much each player moved the chance to win a round, up with kills and
/// down with deaths.
fn impact(odds: &Odds, insights: &MatchInsights) -> HashMap<(usize, Seat), f64> {
    let mut impact = HashMap::new();
    for kill in &insights.kills {
        let round = &insights.rounds[kill.round - 1];
        let Some(swing) = swing(odds, round, kill, &insights.kills) else {
            continue;
        };
        let moved = swing.before - swing.after;
        *impact.entry((kill.round, kill.victim.seat)).or_default() -= moved;
        if let Some(killer) = &kill.killer {
            *impact.entry((kill.round, killer.seat)).or_default() += moved;
        }
    }
    impact
}

/// Everything about one match, for its page.
pub fn one(insights: &MatchInsights, odds: &Odds) -> Value {
    let impact = impact(odds, insights);
    let mut value = json!(insights);
    value["oddsRounds"] = json!(odds.rounds);
    value["kills"] = insights
        .kills
        .iter()
        .map(|kill| kill_json(odds, insights, kill))
        .collect();
    for (round, json) in insights
        .rounds
        .iter()
        .zip(value["rounds"].as_array_mut().into_iter().flatten())
    {
        json["chances"] = round
            .states
            .iter()
            .map(|state| json!(short(odds.of(state, round.side).win)))
            .collect();
        for player in json["players"].as_array_mut().into_iter().flatten() {
            let seat = player["seat"].as_u64().unwrap_or(0) as Seat;
            let moved = impact.get(&(round.number, seat)).copied().unwrap_or(0.0);
            player["impact"] = json!(short(moved));
        }
    }
    value
}

/// The player's own fights, rounds and grenades in every match.
pub fn all(matches: &BTreeMap<String, Arc<MatchInsights>>, odds: &Odds) -> Value {
    let matches = matches
        .iter()
        .map(|(id, insights)| (id.clone(), own_part(insights, odds)))
        .collect::<serde_json::Map<_, _>>();
    json!({
        "matches": matches,
        "odds": { "rounds": odds.rounds, "table": table(odds) },
    })
}

fn own_part(insights: &MatchInsights, odds: &Odds) -> Value {
    let owner = insights.owner;
    let impact = impact(odds, insights);
    let mine = |kill: &&Kill| {
        kill.victim.seat == owner
            || kill
                .killer
                .as_ref()
                .is_some_and(|killer| killer.seat == owner)
    };
    let rounds = insights
        .rounds
        .iter()
        // Rounds before they joined or after they left are not theirs.
        .filter(|round| round.side != Side::Unknown)
        .map(|round| {
            let me = round.players.iter().find(|player| player.seat == owner);
            let mates = round
                .players
                .iter()
                .filter(|player| player.side == round.side && player.seat != owner)
                .map(|player| player.equipment)
                .collect::<Vec<_>>();
            let (ours, theirs) = match round.side {
                Side::Terrorist => (round.t, round.ct),
                _ => (round.ct, round.t),
            };
            let start = round.states.first();
            json!({
                "number": round.number,
                "live": round.live,
                "end": round.end,
                "side": round.side,
                "won": round.winner == round.side,
                "reason": round.reason,
                "plant": round.plant,
                "ours": ours,
                "theirs": theirs,
                "chance": start.map(|state| short(odds.of(state, round.side).win)),
                "me": me,
                "matesEquipment": mates.iter().sum::<u32>() / mates.len().max(1) as u32,
                "clutch": round.clutches.iter().find(|clutch| clutch.seat == owner),
                "contact": round.contact,
                "impact": short(impact.get(&(round.number, owner)).copied().unwrap_or(0.0)),
            })
        })
        .collect::<Vec<_>>();
    // Who else had the same against them, to tell a habit from the game.
    let mut others = HashMap::<_, [usize; 2]>::new();
    let mut other_fights = 0;
    for kill in &insights.kills {
        let Some(killer) = &kill.killer else { continue };
        for (fighter, won) in [(killer, true), (&kill.victim, false)] {
            if fighter.seat == owner {
                continue;
            }
            other_fights += 1;
            for sign in &fighter.signs {
                let count = others.entry(*sign).or_default();
                count[0] += 1;
                count[1] += usize::from(won);
            }
        }
    }
    json!({
        "map": insights.map,
        "geometry": insights.geometry,
        "owner": owner,
        "players": insights.players,
        "rank": insights.rank,
        "rounds": rounds,
        "fights": insights.kills.iter().filter(mine)
            .map(|kill| kill_json(odds, insights, kill)).collect::<Vec<_>>(),
        "mates": insights.kills.iter().filter(|kill| kill.witness.is_some()).map(|kill| {
            let swing = swing(odds, &insights.rounds[kill.round - 1], kill, &insights.kills);
            json!({
                "round": kill.round,
                "tick": kill.tick,
                "seat": kill.victim.seat,
                "place": kill.victim.place,
                "distance": kill.witness,
                "traded": kill.traded,
                "back": swing.map(|swing| short(swing.back)),
            })
        }).collect::<Vec<_>>(),
        "throws": insights.throws,
        "others": {
            "fights": other_fights,
            "signs": others.into_iter().map(|(sign, count)| {
                (json!(sign).as_str().unwrap_or_default().to_owned(), json!(count))
            }).collect::<serde_json::Map<_, _>>(),
        },
    })
}

/// The odds themselves with even gear, for whoever wants to check them.
fn table(odds: &Odds) -> Vec<Value> {
    let mut table = Vec::new();
    for planted in [false, true] {
        for t in 1..=5_u8 {
            for ct in 1..=5_u8 {
                let state = State {
                    tick: 0,
                    t,
                    ct,
                    planted,
                    t_gear: u32::from(t) * 4500,
                    ct_gear: u32::from(ct) * 4500,
                };
                let chance = odds.of(&state, Side::Terrorist);
                table.push(json!({
                    "t": t, "ct": ct, "planted": planted,
                    "win": short(chance.win), "rounds": chance.rounds,
                }));
            }
        }
    }
    table
}
