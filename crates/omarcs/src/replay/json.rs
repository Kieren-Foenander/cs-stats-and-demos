//! What the website asks for: the match at a glance, then a round at a time.

use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{Item, PlayerTracks, Replay};
use crate::match_facts::{MatchFacts, PlayerId, RoundFact, Side};

fn text(id: Option<PlayerId>) -> Option<String> {
    id.map(|id| id.0.to_string())
}

/// Numbers as short as they were before becoming doubles.
fn shorten(value: Value) -> Value {
    match value {
        Value::Array(values) => values.into_iter().map(shorten).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(name, value)| (name, shorten(value)))
            .collect(),
        Value::Number(number) if number.is_f64() => number
            .as_f64()
            .and_then(|number| (number as f32).to_string().parse::<f64>().ok())
            .map_or(Value::Null, |number| json!(number)),
        value => value,
    }
}

/// Ticks of a round, from its start until the next one begins.
fn span(round: &RoundFact) -> (i32, i32) {
    (
        round.start_tick,
        round.official_end_tick.max(round.end_tick),
    )
}

impl Replay {
    pub fn overview(&self, facts: &MatchFacts, player: PlayerId) -> Value {
        let side = sides(facts);
        let players = facts
            .players
            .iter()
            .map(|fact| {
                json!({
                    "steamId": text(Some(fact.steam_id)),
                    "name": fact.name,
                    "look": self.looks.get(&fact.steam_id),
                })
            })
            .collect::<Vec<_>>();
        let rounds = facts
            .rounds
            .iter()
            .enumerate()
            .map(|(index, round)| self.round_summary(facts, round, &side[index]))
            .collect::<Vec<_>>();
        shorten(json!({
            "map": facts.map,
            "tickRate": 64,
            "player": text(Some(player)),
            "players": players,
            "weapons": facts.ticks.weapon_names(),
            "ranks": facts.ranks.iter().map(|rank| json!({
                "player": text(rank.player),
                "kind": rank.kind,
                "before": rank.before,
                "after": rank.after,
                "wins": rank.wins,
            })).collect::<Vec<_>>(),
            "rounds": rounds,
        }))
    }

    fn round_summary(
        &self,
        facts: &MatchFacts,
        round: &RoundFact,
        side: &BTreeMap<PlayerId, Side>,
    ) -> Value {
        let (from, to) = span(round);
        let inside = |tick: i32| (from..=to).contains(&tick);
        let live = round.freeze_end_tick.unwrap_or(from);
        let players = side
            .iter()
            .filter_map(|(player, side)| {
                let tracks = self.players.get(player)?;
                Some(json!({
                    "steamId": text(Some(*player)),
                    "side": side,
                    // Worth of what they carry and the money left after buying.
                    "equipment": tracks.equipment.at(live + 64),
                    "money": tracks.money.at(live + 64),
                    "spent": tracks.spent.at(live + 64),
                }))
            })
            .collect::<Vec<_>>();
        let plant = self.bombs.iter().find(|bomb| inside(bomb.from));
        json!({
            "number": round.number,
            "start": from,
            "live": round.freeze_end_tick,
            "end": round.end_tick,
            "officialEnd": to,
            "winner": round.winner,
            "reason": round.reason,
            "players": players,
            "plant": plant.map(|bomb| json!({ "tick": bomb.from, "site": bomb.site })),
            "bomb": self.bomb_events.iter().filter(|event| inside(event.tick)).collect::<Vec<_>>(),
            "kills": facts.kills.iter().filter(|kill| inside(kill.tick)).map(|kill| json!({
                "tick": kill.tick,
                "attacker": text(kill.attacker),
                "victim": text(kill.victim),
                "assister": text(kill.assister),
                "attackerSide": kill.attacker_side,
                "victimSide": kill.victim_side,
                "weapon": kill.weapon,
                "headshot": kill.headshot,
                "throughSmoke": kill.through_smoke,
                "throughWall": kill.through_wall,
                "noScope": kill.no_scope,
                "attackerBlind": kill.attacker_blind,
                "flashAssist": kill.flash_assist,
            })).collect::<Vec<_>>(),
        })
    }

    /// Everything that happens in a round apart from the players' movement.
    pub fn round(&self, facts: &MatchFacts, round: &RoundFact) -> Value {
        let (from, to) = span(round);
        let overlaps = |start: i32, end: i32| start <= to && end >= from;
        let inside = |tick: i32| (from..=to).contains(&tick);
        let players = self
            .players
            .iter()
            .map(|(id, tracks)| (id.0.to_string(), tracks.json(from, to)))
            .collect::<serde_json::Map<_, _>>();
        shorten(json!({
            "from": from,
            "to": to,
            "players": players,
            "items": self.items.iter().enumerate()
                .filter(|(_, item)| overlaps(item.from, item.to))
                .map(|(index, item)| (index.to_string(), item.json(from, to)))
                .collect::<serde_json::Map<_, _>>(),
            // Leftovers of the round before are cleared away as this one starts.
            "grenades": self.grenades.iter().filter(|grenade| inside(grenade.thrown)).collect::<Vec<_>>(),
            "fires": self.fires.iter().filter(|fire| inside(fire.from)).collect::<Vec<_>>(),
            "bombs": self.bombs.iter().filter(|bomb| inside(bomb.from)).collect::<Vec<_>>(),
            "purchases": self.purchases.iter().filter(|bought| inside(bought.tick)).collect::<Vec<_>>(),
            "blinds": facts.blinds.iter().filter(|blind| inside(blind.tick)).map(|blind| json!({
                "tick": blind.tick,
                "attacker": text(blind.attacker),
                "victim": text(blind.victim),
                "seconds": blind.duration_seconds,
            })).collect::<Vec<_>>(),
            "damages": facts.damages.iter().filter(|damage| inside(damage.tick)).map(|damage| json!({
                "tick": damage.tick,
                "attacker": text(damage.attacker),
                "victim": text(damage.victim),
                "weapon": damage.weapon,
                "damage": damage.health_damage,
            })).collect::<Vec<_>>(),
            "shots": facts.bullets.iter().filter(|bullet| inside(bullet.tick)).map(|bullet| json!([
                bullet.tick,
                text(bullet.player),
                super::rounded(bullet.origin),
                bullet.angles.map(|angle| (angle * 100.0).round() / 100.0),
            ])).collect::<Vec<_>>(),
            "fired": facts.shots.iter().filter(|shot| inside(shot.tick)).map(|shot| json!([
                shot.tick,
                text(shot.player),
                shot.weapon,
            ])).collect::<Vec<_>>(),
        }))
    }
}

impl PlayerTracks {
    fn json(&self, from: i32, to: i32) -> Value {
        json!({
            "armor": self.armor.between(from, to),
            "helmet": self.helmet.between(from, to),
            "kit": self.kit.between(from, to),
            "money": self.money.between(from, to),
            "equipment": self.equipment.between(from, to),
            "scoped": self.scoped.between(from, to),
            "zoom": self.zoom.between(from, to),
            "walking": self.walking.between(from, to),
            "airborne": self.airborne.between(from, to),
            "place": self.place.between(from, to),
            "carried": self.carried.between(from, to),
            "held": self.held.between(from, to),
            "punch": self.punch.between(from, to),
        })
    }
}

impl Item {
    fn json(&self, from: i32, to: i32) -> Value {
        let holder = self.holder.between(from, to).0;
        json!({
            "definition": self.definition,
            "name": self.name,
            "paint": self.paint,
            "statTrak": self.stat_trak,
            "stickers": self.stickers,
            "nameTag": self.name_tag,
            "firstOwner": text(self.first_owner),
            "from": self.from,
            "to": self.to,
            "holder": holder.into_iter().map(|(tick, player)| (tick, text(player))).collect::<Vec<_>>(),
            "clip": self.clip.between(from, to),
            "reserve": self.reserve.between(from, to),
            "reloading": self.reloading.between(from, to),
            "silenced": self.silenced.between(from, to),
            "lying": self.lying.between(from, to),
        })
    }
}

/// The side each player was on in each round.
fn sides(facts: &MatchFacts) -> Vec<BTreeMap<PlayerId, Side>> {
    let mut rounds = vec![BTreeMap::new(); facts.rounds.len()];
    for row in 0..facts.ticks.len() {
        rounds[facts.ticks.round_index(row)].insert(facts.ticks.player(row), facts.ticks.side(row));
    }
    rounds
}
