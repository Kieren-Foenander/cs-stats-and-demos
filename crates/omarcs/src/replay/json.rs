//! What the website asks for: the match at a glance, then a round at a time.

use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};

use super::{GrenadeKind, Item, PlayerTracks, Replay};
use crate::ballistics;
use crate::duels::Timeline;
use crate::geometry::Mesh;
use crate::match_facts::{MatchFacts, PlayerId, RoundFact, Side};

const LONGEST_SHOT: f32 = 8192.0;
/// How far below an explosion the ground may be to be marked.
const GROUND: f32 = 128.0;
/// How far a body can roll from where someone died, and how deep it can drop.
const TUMBLE: f32 = 190.0;
const DROP: f32 = 420.0;
const BEHIND_STEP: usize = 8;
/// Where that camera wants to be: back from the head, and to its right.
const BEHIND: [f64; 2] = [105.0, 20.0];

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
    pub fn round(&self, facts: &MatchFacts, round: &RoundFact, mesh: Option<&Mesh>) -> Value {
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
            "grenades": self.grenades.iter().filter(|grenade| inside(grenade.thrown)).map(|grenade| {
                let mut told = json!(grenade);
                // What an explosion leaves its mark on.
                let ground = mesh.and_then(|mesh| mesh.closest_surface(grenade.position, [0.0, 0.0, -1.0], GROUND));
                if let (GrenadeKind::He, Some((distance, normal))) = (grenade.kind, ground) {
                    told["ground"] = json!([grenade.position[2] - distance, normal]);
                }
                told
            }).collect::<Vec<_>>(),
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
            "shots": facts.bullets.iter().filter(|bullet| inside(bullet.tick)).map(|bullet| {
                let way = ballistics::bullet_direction(bullet)
                    .unwrap_or_else(|| ballistics::aim_direction(bullet));
                let wall = mesh.and_then(|mesh| mesh.closest_surface(bullet.origin, way.map(|value| value as f32), LONGEST_SHOT));
                json!([
                    bullet.tick,
                    text(bullet.player),
                    super::rounded(bullet.origin),
                    way.map(|value| (value * 1e5).round() / 1e5),
                    wall.map(|(distance, _)| super::tenths(distance)),
                    wall.map(|(_, normal)| normal.map(|value| (value * 1e2).round() / 1e2)),
                    mesh.and_then(|mesh| mesh.surface(bullet.origin, way.map(|value| value as f32), LONGEST_SHOT)),
                ])
            }).collect::<Vec<_>>(),
            "sounds": self.sounds.iter().filter(|sound| inside(sound.tick)).map(|sound| json!([
                sound.tick,
                sound.name,
                text(sound.player),
                sound.at,
            ])).collect::<Vec<_>>(),
            "hits": hits(facts, inside),
            "falls": self.falls(facts, mesh, inside),
            "behind": mesh.map(|mesh| behind(facts, mesh, from, to)),
            "fired": facts.shots.iter().filter(|shot| inside(shot.tick)).map(|shot| json!([
                shot.tick,
                text(shot.player),
                shot.weapon,
            ])).collect::<Vec<_>>(),
        }))
    }
}

impl Replay {
    /// Everyone who died: tick, player, what pushed them, where, and the triangles
    /// around there that their body can land on. There can be thousands, so their
    /// corners are packed, in quarter inches from that place.
    fn falls(
        &self,
        facts: &MatchFacts,
        mesh: Option<&Mesh>,
        inside: impl Fn(i32) -> bool,
    ) -> Vec<Value> {
        let timeline = Timeline::new(&facts.ticks);
        facts
            .kills
            .iter()
            .filter(|kill| inside(kill.tick))
            .filter_map(|kill| {
                let victim = kill.victim?;
                let row = timeline.row(victim, kill.tick - 1)?;
                let [x, y, z] = facts.ticks.origin(row);
                let around = mesh.map(|mesh| {
                    mesh.within(
                        [x - TUMBLE, y - TUMBLE, z - DROP],
                        [x + TUMBLE, y + TUMBLE, z + TUMBLE],
                    )
                    .flatten()
                    .flat_map(|[a, b, c]| [a - x, b - y, c - z])
                    .flat_map(|value| ((value * 4.0).round() as i16).to_le_bytes())
                    .collect::<Vec<_>>()
                });
                let push = self
                    .players
                    .get(&victim)
                    .and_then(|it| it.push.at(kill.tick));
                Some(json!([
                    kill.tick,
                    text(Some(victim)),
                    push,
                    [x, y, z],
                    around.map(|bytes| BASE64.encode(bytes)),
                ]))
            })
            .collect()
    }
}

/// Where bullets went into players: tick, shooter, who was hit, the place, the
/// bullet's direction, the part of the body and the damage.
fn hits(facts: &MatchFacts, inside: impl Fn(i32) -> bool) -> Vec<Value> {
    let origins = facts
        .bullets
        .iter()
        .filter_map(|bullet| Some(((bullet.player?, bullet.attack_tick?), bullet.origin)))
        .collect::<BTreeMap<_, _>>();
    facts
        .bullet_hits
        .iter()
        .filter(|hit| inside(hit.tick))
        .filter_map(|hit| {
            let origin = origins.get(&(hit.attacker?, hit.attack_tick?))?;
            let at = std::array::from_fn(|axis| origin[axis] + hit.direction[axis] * hit.distance);
            Some(json!([
                hit.tick,
                text(hit.attacker),
                text(hit.victim),
                super::rounded(at),
                hit.direction.map(|value| (value * 1e3).round() / 1e3),
                hit.hit_group,
                hit.damage,
            ]))
        })
        .collect()
}

/// How much room there is for a camera over each player's right shoulder, every
/// `BEHIND_STEP` ticks, in hundredths of the wanted distance. Has to agree with
/// `behind` in web/src/replay3d.js.
fn behind(facts: &MatchFacts, mesh: &Mesh, from: i32, to: i32) -> Value {
    let timeline = Timeline::new(&facts.ticks);
    let ticks = &facts.ticks;
    let room = |row: usize| {
        let origin = ticks.origin(row);
        let eye = [
            origin[0],
            origin[1],
            origin[2] + 76.0 - 18.0 * ticks.duck_amount(row),
        ];
        let pitch = (ticks.pitch(row) * 0.6 + 8.0).clamp(-35.0, 50.0);
        let [ahead, right, up] = ballistics::basis(f64::from(pitch), f64::from(ticks.yaw(row)));
        // The camera is not a point, so its corners need room too.
        [
            [0.0, 0.0],
            [7.0, 5.0],
            [-7.0, 5.0],
            [7.0, -5.0],
            [-7.0, -5.0],
        ]
        .into_iter()
        .map(|[across, above]| {
            let way = [0, 1, 2].map(|axis| {
                (right[axis] * (BEHIND[1] + across) + up[axis] * above - ahead[axis] * BEHIND[0])
                    as f32
            });
            mesh.closest_hit(eye, way, 1.0).unwrap_or(1.0)
        })
        .fold(1.0, f32::min)
    };
    facts
        .players
        .iter()
        .map(|player| {
            let samples = (from..=to)
                .step_by(BEHIND_STEP)
                .map(|tick| {
                    timeline
                        .row(player.steam_id, tick)
                        .filter(|row| ticks.health(*row) > 0)
                        .map_or(100, |row| (room(row) * 100.0) as u8)
                })
                .collect::<Vec<_>>();
            (player.steam_id.0.to_string(), json!(samples))
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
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
            "charm": self.charm,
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
