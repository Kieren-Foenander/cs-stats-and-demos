//! The player's grenades: how each was thrown, where it landed and what it did.

use serde::{Deserialize, Serialize};

use super::sight::{Sight, distance};
use super::{Seat, Seats, tenth};
use crate::match_facts::{MatchFacts, PlayerId, RoundFact, Side};
use crate::replay::{Grenade, GrenadeKind};

const SECOND: i32 = 64;
/// An enemy has to turn away or lose sight of the fight for about this long
/// before a flash is worth pushing on.
pub const GOOD_FLASH_SECONDS: f32 = 1.5;
/// The longest a fire burns, with a little to spare for the last hit.
const FIRE_TICKS: i32 = 8 * SECOND;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stance {
    Standing,
    Crouching,
    Walking,
    Running,
    Jumping,
}

/// Which mouse buttons, told from how fast the grenade left the hand.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Click {
    Left,
    Both,
    Right,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Throw {
    pub round: usize,
    pub tick: i32,
    pub kind: GrenadeKind,
    pub side: Side,
    /// Where their feet were on the ground: for a jump throw, where it began.
    pub from: [f32; 3],
    pub place: String,
    /// Pitch and yaw as the grenade was let go.
    pub angles: [f32; 2],
    pub stance: Stance,
    pub click: Click,
    /// When and where it went off. Without a time, the round ended first.
    pub popped: Option<i32>,
    pub land: [f32; 3],
    pub land_place: String,
    pub damage: i32,
    pub team_damage: i32,
    pub blinded: Vec<Blinded>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Blinded {
    pub seat: Seat,
    pub seconds: f32,
    pub enemy: bool,
    /// The tick they were killed by the other side while still blind.
    pub died: Option<i32>,
}

pub fn kind_of(weapon: &str) -> Option<GrenadeKind> {
    Some(match weapon {
        "Smoke Grenade" => GrenadeKind::Smoke,
        "Flashbang" => GrenadeKind::Flash,
        "High Explosive Grenade" => GrenadeKind::He,
        "Molotov" => GrenadeKind::Molotov,
        "Incendiary Grenade" => GrenadeKind::Incendiary,
        "Decoy Grenade" => GrenadeKind::Decoy,
        _ => return None,
    })
}

/// The grenade behind a damage or kill event, which name fire `inferno`.
pub fn damage_kind(weapon: &str) -> Option<GrenadeKind> {
    Some(match weapon {
        "hegrenade" => GrenadeKind::He,
        "inferno" | "molotov" | "incgrenade" => GrenadeKind::Molotov,
        "flashbang" => GrenadeKind::Flash,
        "smokegrenade" => GrenadeKind::Smoke,
        "decoy" => GrenadeKind::Decoy,
        _ => return None,
    })
}

/// Grenades a player had on them.
pub fn carried(facts: &MatchFacts, player: PlayerId, tick: i32) -> Vec<GrenadeKind> {
    let replay = &facts.replay;
    let mut kinds = replay
        .players
        .get(&player)
        .and_then(|tracks| tracks.carried.at(tick))
        .into_iter()
        .flatten()
        .filter_map(|item| kind_of(replay.items[*item].name))
        .collect::<Vec<_>>();
    kinds.sort();
    kinds
}

/// Names for spots on the map, learned from where players walked.
pub struct Places(Vec<([f32; 3], String)>);

impl Places {
    pub fn new(sight: &Sight) -> Self {
        let mut places = Vec::new();
        for (player, tracks) in &sight.facts.replay.players {
            for (index, (from, name)) in tracks.place.0.iter().enumerate() {
                let to = tracks
                    .place
                    .0
                    .get(index + 1)
                    .map_or(from + SECOND, |(next, _)| *next);
                if name.is_empty() {
                    continue;
                }
                for tick in (*from..to.min(from + 60 * SECOND)).step_by(24) {
                    if sight.alive(*player, tick)
                        && let Some(at) = sight.origin(*player, tick)
                    {
                        places.push((at, name.clone()));
                    }
                }
            }
        }
        Self(places)
    }

    pub fn near(&self, point: [f32; 3]) -> &str {
        self.0
            .iter()
            .min_by(|(a, _), (b, _)| distance(*a, point).total_cmp(&distance(*b, point)))
            .filter(|(at, _)| distance(*at, point) < 600.0)
            .map_or("", |(_, name)| name)
    }
}

pub fn throws(
    sight: &Sight,
    seats: &Seats,
    places: &Places,
    player: PlayerId,
    round: &RoundFact,
) -> Vec<Throw> {
    let facts = sight.facts;
    let mut throws = facts
        .replay
        .grenades
        .iter()
        .filter(|grenade| grenade.thrower == Some(player))
        .filter(|grenade| (round.start_tick..=round.official_end_tick).contains(&grenade.thrown))
        .filter_map(|grenade| throw(sight, seats, places, player, round, grenade))
        .collect::<Vec<_>>();
    for damage in facts
        .damages
        .iter()
        .filter(|damage| damage.attacker == Some(player) && damage.victim != Some(player))
        .filter(|damage| (round.start_tick..=round.official_end_tick).contains(&damage.tick))
    {
        let Some(kind) = damage_kind(&damage.weapon) else {
            continue;
        };
        let lasts = match kind {
            GrenadeKind::He => 2,
            GrenadeKind::Molotov => FIRE_TICKS,
            _ => continue,
        };
        let source = throws.iter_mut().rev().find(|throw| {
            (throw.kind == kind
                || (kind == GrenadeKind::Molotov && throw.kind == GrenadeKind::Incendiary))
                && throw
                    .popped
                    .is_some_and(|popped| (popped - 2..=popped + lasts).contains(&damage.tick))
        });
        if let Some(throw) = source {
            if damage.attacker_side == damage.victim_side {
                throw.team_damage += damage.health_damage;
            } else {
                throw.damage += damage.health_damage;
            }
        }
    }
    throws
}

fn throw(
    sight: &Sight,
    seats: &Seats,
    places: &Places,
    player: PlayerId,
    round: &RoundFact,
    grenade: &Grenade,
) -> Option<Throw> {
    let facts = sight.facts;
    let ticks = &facts.ticks;
    let release = grenade.thrown + RELEASE_OFFSET;
    let row = sight.row(player, release)?;
    let tracks = facts.replay.players.get(&player)?;
    let flying = |tick: i32| tracks.airborne.at(tick) == Some(&true);
    let speed = ticks.velocity(row);
    let stance = if flying(release) {
        Stance::Jumping
    } else if ticks.duck_amount(row) > 0.5 {
        Stance::Crouching
    } else if speed < 10.0 {
        Stance::Standing
    } else if speed < 140.0 {
        Stance::Walking
    } else {
        Stance::Running
    };
    let feet = (release - 2 * SECOND..=release)
        .rev()
        .find(|tick| !flying(*tick))
        .and_then(|tick| sight.origin(player, tick))
        .unwrap_or_else(|| ticks.origin(row));
    let side = ticks.side(row);
    let blinded = grenade
        .popped
        .filter(|_| grenade.kind == GrenadeKind::Flash)
        .map(|popped| blinded(facts, seats, player, side, popped))
        .unwrap_or_default();
    Some(Throw {
        round: round.number,
        tick: grenade.thrown,
        kind: grenade.kind,
        side,
        from: feet.map(|value| (value * 100.0).round() / 100.0),
        place: tracks.place.at(release).cloned().unwrap_or_default(),
        angles: [ticks.pitch(row), ticks.yaw(row)].map(|angle| (angle * 100.0).round() / 100.0),
        stance,
        click: click(
            ticks.pitch(row),
            player_velocity(sight, player, release),
            grenade,
        ),
        popped: grenade.popped,
        land: grenade.position,
        land_place: places.near(grenade.position).to_owned(),
        damage: 0,
        team_damage: 0,
        blinded,
    })
}

/// The projectile appears in the demo on the tick it is let go, one tick
/// after the view that aimed it.
pub const RELEASE_OFFSET: i32 = -1;

pub fn player_velocity(sight: &Sight, player: PlayerId, tick: i32) -> [f32; 3] {
    let (Some(from), Some(to)) = (sight.origin(player, tick - 1), sight.origin(player, tick))
    else {
        return [0.0; 3];
    };
    [0, 1, 2].map(|axis| (to[axis] - from[axis]) * SECOND as f32)
}

/// The game throws at full speed with the left button, about a third of it
/// with the right, and in between with both. The thrower's own movement is
/// added on top, 1.25 times over.
fn click(_pitch: f32, running: [f32; 3], grenade: &Grenade) -> Click {
    let own = [0, 1, 2].map(|axis| grenade.velocity[axis] - 1.25 * running[axis]);
    let speed = own.iter().map(|value| value * value).sum::<f32>().sqrt();
    match speed {
        speed if speed > 560.0 => Click::Left,
        speed if speed > 330.0 => Click::Both,
        _ => Click::Right,
    }
}

fn blinded(
    facts: &MatchFacts,
    seats: &Seats,
    thrower: PlayerId,
    side: Side,
    popped: i32,
) -> Vec<Blinded> {
    facts
        .blinds
        .iter()
        .filter(|blind| blind.attacker == Some(thrower))
        .filter(|blind| (popped - 1..=popped + 2).contains(&blind.tick))
        .filter_map(|blind| {
            let until = blind.tick + (blind.duration_seconds * SECOND as f32) as i32;
            let died = facts.kills.iter().find(|kill| {
                kill.victim == blind.victim
                    && (blind.tick..=until).contains(&kill.tick)
                    && kill.attacker_side != kill.victim_side
            });
            Some(Blinded {
                seat: seats.of(blind.victim?)?,
                seconds: tenth(blind.duration_seconds),
                enemy: blind.victim_side != side,
                died: died.map(|kill| kill.tick),
            })
        })
        .collect()
}
