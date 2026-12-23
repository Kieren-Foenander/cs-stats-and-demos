//! A round as a list of situations: who was alive, was the bomb down, how good
//! was the gear. Also who bought what, and what each player did.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::sight::{ON_SCREEN_DEGREES, Sight, distance};
use super::utility::{self, GOOD_FLASH_SECONDS, damage_kind};
use super::{Kill, Seat, Seats, opposite};
use crate::match_facts::{MatchFacts, PlayerId, RoundFact, Side, round_index_for_tick};
use crate::replay::GrenadeKind;

const SECOND: i32 = 64;

/// Average worth of what each player of a team carries once the round is on.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Buy {
    Pistol,
    Eco,
    Force,
    Full,
}

/// A rifle with armour costs 3700 or more, a pistol with armour about 1200.
const FULL_BUY: u32 = 3500;
const ECO: u32 = 1500;

impl Buy {
    pub fn new(average: u32, pistol_round: bool) -> Self {
        match average {
            _ if pistol_round => Self::Pistol,
            average if average >= FULL_BUY => Self::Full,
            average if average < ECO => Self::Eco,
            _ => Self::Force,
        }
    }
}

/// How a round stands between two events.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct State {
    pub tick: i32,
    pub t: u8,
    pub ct: u8,
    pub planted: bool,
    /// Worth of what the living carry, for each side.
    #[serde(rename = "tGear")]
    pub t_gear: u32,
    #[serde(rename = "ctGear")]
    pub ct_gear: u32,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundInsight {
    pub number: usize,
    pub start: i32,
    pub live: i32,
    pub end: i32,
    pub winner: Side,
    pub reason: String,
    /// The side of the Match Report's player.
    pub side: Side,
    pub plant: Option<Plant>,
    pub t: Option<Team>,
    pub ct: Option<Team>,
    pub states: Vec<State>,
    pub clutches: Vec<Clutch>,
    pub players: Vec<PlayerRound>,
    pub contact: Option<Contact>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct Plant {
    pub tick: i32,
    pub site: char,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct Team {
    /// Average per player.
    pub equipment: u32,
    pub buy: Buy,
}

/// One player left against at least one enemy.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct Clutch {
    pub seat: Seat,
    pub tick: i32,
    pub against: u8,
    pub won: bool,
    pub kills: usize,
    pub survived: bool,
}

/// The first time the Match Report's player and an enemy were in view.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Contact {
    pub tick: i32,
    pub at: [f32; 3],
    pub place: String,
    pub enemy: Seat,
    pub distance: f32,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerRound {
    pub seat: Seat,
    pub side: Side,
    pub kills: usize,
    pub headshots: usize,
    pub assists: usize,
    pub damage: i32,
    pub grenade_damage: i32,
    pub trades: usize,
    pub died: bool,
    /// Killed, assisted, survived or was traded: the parts of KAST.
    pub kast: bool,
    /// Money at the start of the round, before buying.
    pub money: i32,
    pub equipment: u32,
    /// Enemies blinded for long enough to matter.
    pub flashed: usize,
    pub threw: Vec<GrenadeKind>,
    /// Carried to the end of the round or to the grave.
    pub unused: Vec<GrenadeKind>,
    /// Worth of what a survivor still had at the end.
    pub kept: u32,
}

/// The side each player was on in each round.
pub fn sides(facts: &MatchFacts) -> Vec<BTreeMap<PlayerId, Side>> {
    let mut rounds = vec![BTreeMap::new(); facts.rounds.len()];
    for row in 0..facts.ticks.len() {
        rounds[facts.ticks.round_index(row)].insert(facts.ticks.player(row), facts.ticks.side(row));
    }
    rounds
}

pub fn calculate(
    sight: &Sight,
    seats: &Seats,
    sides: &BTreeMap<PlayerId, Side>,
    round: &RoundFact,
    owner: PlayerId,
    mut kills: Vec<&mut Kill>,
) -> RoundInsight {
    let facts = sight.facts;
    let live = round.freeze_end_tick.unwrap_or(round.start_tick);
    let plant = facts
        .replay
        .bombs
        .iter()
        .find(|bomb| (round.start_tick..=round.end_tick).contains(&bomb.from))
        .map(|bomb| Plant {
            tick: bomb.from,
            site: bomb.site,
        });
    let players = players(sight, seats, sides, round, live, &kills);
    let team = |side: Side| {
        let members = players
            .iter()
            .filter(|player| player.side == side)
            .collect::<Vec<_>>();
        let count = members.len() as u32;
        (count > 0).then(|| {
            let equipment = members.iter().map(|player| player.equipment).sum::<u32>() / count;
            let money = members.iter().map(|player| player.money).sum::<i32>() / count as i32;
            Team {
                equipment,
                // Only the first round of a half starts with this little.
                buy: Buy::new(equipment, money <= 1000 && equipment <= 1000),
            }
        })
    };
    let (t, ct) = (team(Side::Terrorist), team(Side::CounterTerrorist));
    let (states, clutches) = states(sight, seats, sides, round, live, plant, &mut kills);
    RoundInsight {
        number: round.number,
        start: round.start_tick,
        live,
        end: round.end_tick,
        winner: round.winner,
        reason: round.reason.clone(),
        side: sides.get(&owner).copied().unwrap_or_default(),
        plant,
        t,
        ct,
        states,
        clutches,
        players,
        contact: contact(sight, seats, owner, live, round.end_tick),
    }
}

/// Follows a round kill by kill, and tells each kill which state it led to.
fn states(
    sight: &Sight,
    seats: &Seats,
    sides: &BTreeMap<PlayerId, Side>,
    round: &RoundFact,
    live: i32,
    plant: Option<Plant>,
    kills: &mut [&mut Kill],
) -> (Vec<State>, Vec<Clutch>) {
    let mut alive = sides
        .iter()
        .filter(|(player, _)| sight.alive(**player, live))
        .map(|(player, side)| (*player, *side))
        .collect::<BTreeMap<_, _>>();
    let replay = &sight.facts.replay;
    let state = |alive: &BTreeMap<PlayerId, Side>, tick: i32| {
        let count = |side: Side| alive.values().filter(|other| **other == side).count() as u8;
        let gear = |side: Side| {
            alive
                .iter()
                .filter(|(_, other)| **other == side)
                .filter_map(|(player, _)| replay.players.get(player)?.equipment.at(tick).copied())
                .sum::<u32>()
        };
        State {
            tick,
            t: count(Side::Terrorist),
            ct: count(Side::CounterTerrorist),
            planted: plant.is_some_and(|plant| plant.tick <= tick),
            t_gear: gear(Side::Terrorist),
            ct_gear: gear(Side::CounterTerrorist),
        }
    };
    // Gear a second in, once the last purchases have landed.
    let mut states = vec![State {
        tick: live,
        ..state(&alive, live + SECOND)
    }];
    let mut clutches = Vec::<Clutch>::new();
    let mut planted = plant;
    kills.sort_by_key(|kill| kill.tick);
    let total_kills = |seat: Seat, from: i32, kills: &[&mut Kill]| {
        kills
            .iter()
            .filter(|kill| kill.tick >= from && kill.tick <= round.end_tick)
            .filter(|kill| {
                kill.killer
                    .as_ref()
                    .is_some_and(|killer| killer.seat == seat)
            })
            .count()
    };
    let mut last_standing = Vec::new();
    for index in 0..kills.len() {
        let tick = kills[index].tick;
        if tick > round.end_tick {
            break;
        }
        if let Some(plant) = planted.take_if(|plant| plant.tick <= tick) {
            states.push(state(&alive, plant.tick));
        }
        let victim = seats.0[usize::from(kills[index].victim.seat)];
        alive.remove(&victim);
        states.push(state(&alive, tick));
        kills[index].state = Some(states.len() - 1);
        for side in [Side::Terrorist, Side::CounterTerrorist] {
            let against = alive.values().filter(|other| **other != side).count() as u8;
            let mut left = alive.iter().filter(|(_, other)| **other == side);
            if let (Some((player, _)), None) = (left.next(), left.next())
                && against > 0
                && !last_standing.contains(&side)
                && let Some(seat) = seats.of(*player)
            {
                last_standing.push(side);
                clutches.push(Clutch {
                    seat,
                    tick,
                    against,
                    won: round.winner == side,
                    kills: total_kills(seat, tick, kills),
                    survived: sight.alive(*player, round.end_tick),
                });
            }
        }
    }
    if let Some(plant) = planted {
        states.push(state(&alive, plant.tick));
    }
    (states, clutches)
}

fn players(
    sight: &Sight,
    seats: &Seats,
    sides: &BTreeMap<PlayerId, Side>,
    round: &RoundFact,
    live: i32,
    kills: &[&mut Kill],
) -> Vec<PlayerRound> {
    let facts = sight.facts;
    let inside = |tick: i32| round_index_for_tick(&facts.rounds, tick) == Some(round.number - 1);
    sides
        .iter()
        .filter_map(|(player, side)| {
            let seat = seats.of(*player)?;
            let tracks = facts.replay.players.get(player);
            let money_at = |tick: i32| {
                let tracks = tracks?;
                Some(tracks.money.at(tick)? + tracks.spent.at(tick).unwrap_or(&0))
            };
            let by_me = |kill: &&&mut Kill| {
                kill.killer
                    .as_ref()
                    .is_some_and(|killer| killer.seat == seat)
            };
            let death = kills.iter().find(|kill| kill.victim.seat == seat);
            // KAST does not count dying to a teammate, the bomb or a fall.
            let lost = death.filter(|kill| kill.killer.is_some());
            let mut record = PlayerRound {
                seat,
                side: *side,
                kills: kills.iter().filter(by_me).count(),
                headshots: kills
                    .iter()
                    .filter(by_me)
                    .filter(|kill| kill.headshot)
                    .count(),
                assists: kills
                    .iter()
                    .filter(|kill| kill.assister == Some(seat) && kill.killer.is_some())
                    .count(),
                // One kill can avenge two teammates.
                trades: kills
                    .iter()
                    .filter_map(|kill| kill.traded.filter(|trade| trade.by == seat))
                    .map(|trade| trade.tick)
                    .collect::<BTreeSet<_>>()
                    .len(),
                died: death.is_some(),
                money: money_at(live + SECOND).unwrap_or(0),
                equipment: tracks
                    .and_then(|tracks| tracks.equipment.at(live + SECOND))
                    .copied()
                    .unwrap_or(0),
                flashed: facts
                    .blinds
                    .iter()
                    .filter(|blind| blind.attacker == Some(*player) && inside(blind.tick))
                    .filter(|blind| blind.victim_side == opposite(*side))
                    .filter(|blind| blind.duration_seconds >= GOOD_FLASH_SECONDS)
                    .count(),
                threw: facts
                    .replay
                    .grenades
                    .iter()
                    .filter(|grenade| grenade.thrower == Some(*player) && inside(grenade.thrown))
                    .map(|grenade| grenade.kind)
                    .collect(),
                unused: match death {
                    Some(kill) => kill.unused.clone(),
                    None => utility::carried(facts, *player, round.end_tick),
                },
                ..Default::default()
            };
            record.kast =
                record.kills + record.assists > 0 || lost.is_none_or(|kill| kill.traded.is_some());
            for damage in facts.damages.iter().filter(|damage| {
                damage.attacker == Some(*player)
                    && damage.victim != Some(*player)
                    && damage.attacker_side != damage.victim_side
                    && inside(damage.tick)
            }) {
                record.damage += damage.health_damage;
                if damage_kind(&damage.weapon).is_some() {
                    record.grenade_damage += damage.health_damage;
                }
            }
            if !record.died {
                record.kept = tracks
                    .and_then(|tracks| tracks.equipment.at(round.end_tick))
                    .copied()
                    .unwrap_or(0);
            }
            Some(record)
        })
        .collect()
}

fn contact(sight: &Sight, seats: &Seats, player: PlayerId, from: i32, to: i32) -> Option<Contact> {
    for tick in (from..=to).step_by(8) {
        if !sight.alive(player, tick) {
            return None;
        }
        let side = sight.side(player, tick);
        for enemy in &seats.0 {
            if sight.side(*enemy, tick) != opposite(side)
                || !sight.alive(*enemy, tick)
                || sight
                    .off_target(player, *enemy, tick)
                    .is_none_or(|off| off > ON_SCREEN_DEGREES)
                || !sight.clear(player, *enemy, tick)
            {
                continue;
            }
            let at = sight.origin(player, tick)?;
            return Some(Contact {
                tick,
                at: at.map(super::tenth),
                place: sight
                    .facts
                    .replay
                    .players
                    .get(&player)
                    .and_then(|tracks| tracks.place.at(tick))
                    .cloned()
                    .unwrap_or_default(),
                enemy: seats.of(*enemy)?,
                distance: distance(at, sight.origin(*enemy, tick)?).round(),
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_team_is_judged_by_what_each_player_carries() {
        assert_eq!(Buy::new(800, true), Buy::Pistol);
        assert_eq!(Buy::new(800, false), Buy::Eco);
        assert_eq!(Buy::new(2400, false), Buy::Force);
        assert_eq!(Buy::new(4600, false), Buy::Full);
    }
}
