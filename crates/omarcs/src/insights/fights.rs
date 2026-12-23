//! What each side of a deadly fight had going for and against them, and the
//! reasons a player lost it.

use serde::{Deserialize, Serialize};

use super::sight::{ON_SCREEN_DEGREES, Sight, degrees_between, distance};
use super::{Seat, tenth};
use crate::ballistics::aim_direction;
use crate::match_facts::{KillFact, PlayerId, RoundFact, Side};

const SECOND: i32 = 64;
/// How far back a fight can begin before the kill that ends it.
const FIGHT_TICKS: i32 = 4 * SECOND;
/// Bullets further than this from someone were not meant for them.
const MEANT_DEGREES: f32 = 8.0;
/// A gun still moving faster than this share of its top speed sprays wide.
const STEADY: f32 = 0.34;

/// What was in their hands instead of a loaded gun.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Hands {
    Reloading,
    Knife,
    Grenade,
    Bomb,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fighter {
    pub seat: Seat,
    pub side: Side,
    pub at: [f32; 3],
    pub yaw: f32,
    pub place: String,
    pub weapon: String,
    /// Health and armour just before the first bullet of the fight.
    pub health: i32,
    pub armor: i32,
    pub speed: f32,
    /// Degrees between crosshair and enemy when they came into view, and when
    /// the enemy first fired.
    pub off_at_sight: Option<f32>,
    pub off_at_fire: Option<f32>,
    pub shots: usize,
    pub hits: usize,
    /// Shots fired faster than the gun is steady at. Rifles and snipers only.
    pub moving_shots: usize,
    /// Tick of their first bullet at the other.
    pub first_shot: Option<i32>,
    /// Seconds of blindness left, and which side threw the flash.
    pub blind: f32,
    pub blind_by: Option<BlindBy>,
    pub hands: Option<Hands>,
    /// Enemies with a clear line to them and turned their way.
    pub facing: usize,
    /// Living teammates, and how far the nearest one was.
    pub mates: usize,
    pub nearest_mate: Option<f32>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BlindBy {
    Enemy,
    Teammate,
    Themselves,
}

/// Why a player lost a fight, the plainest explanation first.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// Not lost to an enemy: a teammate, the bomb, a fall or their own grenade.
    Bomb,
    OwnGoal,
    Grenade,
    Fire,
    Flashed,
    HandsFull,
    /// The enemy was off their screen when the first bullet came.
    Unseen,
    /// Shot through a smoke or a wall.
    Hidden,
    /// Went back to the same enemy right after being hit by them.
    SecondTry,
    Hurt,
    Outgunned,
    Outnumbered,
    /// Ran into an enemy who was standing still and waiting.
    WalkedIn,
    Moving,
    CrosshairOff,
    /// Fired first and still lost.
    Missed,
    Outaimed,
}

/// The ticks that matter in the fight behind a kill.
#[derive(Clone, Copy, Debug)]
pub struct Moments {
    /// When the two could first see each other, if that is known.
    pub sight: Option<i32>,
    /// The killer's first bullet.
    pub fire: i32,
    pub death: i32,
}

pub fn moments(sight: &Sight, round: &RoundFact, kill: &KillFact) -> Option<Moments> {
    let (killer, victim, death) = (kill.attacker?, kill.victim?, kill.tick);
    let floor = round.start_tick.max(death - FIGHT_TICKS);
    let mut fire = death;
    for tick in shots_at(sight, killer, victim, floor, death)
        .into_iter()
        .map(|(tick, _)| tick)
        .rev()
    {
        // A second without a bullet and it was another fight.
        if fire - tick > SECOND {
            break;
        }
        fire = tick;
    }
    // A bullet can arrive a moment before the demo shows the way was clear.
    let seen = (fire - 2..=(fire + SECOND / 4).min(death))
        .find(|tick| sight.clear(victim, killer, *tick))
        .map(|mut tick| {
            let mut hidden = 0;
            let mut opened = tick;
            while tick > floor && hidden < 6 {
                tick -= 1;
                if sight.clear(victim, killer, tick) {
                    opened = tick;
                    hidden = 0;
                } else {
                    hidden += 1;
                }
            }
            opened
        });
    Some(Moments {
        sight: seen,
        fire,
        death,
    })
}

/// Ticks and speeds of one player's bullets that were meant for another.
fn shots_at(
    sight: &Sight,
    shooter: PlayerId,
    target: PlayerId,
    from: i32,
    to: i32,
) -> Vec<(i32, f32)> {
    let ticks = &sight.facts.ticks;
    let bullets = &sight.facts.bullets;
    let start = bullets.partition_point(|bullet| bullet.tick < from);
    bullets[start..]
        .iter()
        .take_while(|bullet| bullet.tick <= to)
        .filter(|bullet| bullet.player == Some(shooter))
        .filter_map(|bullet| {
            let row = sight.row(target, bullet.tick)?;
            let chest = {
                let [x, y, z] = ticks.origin(row);
                [x, y, z + 50.0 - 12.0 * ticks.duck_amount(row)]
            };
            let off = degrees_between(aim_direction(bullet), bullet.origin, chest);
            let speed = ticks.velocity(sight.row(shooter, bullet.tick)?);
            (off <= MEANT_DEGREES).then_some((bullet.tick, speed))
        })
        .collect()
}

pub fn fighter(
    sight: &Sight,
    seat: Seat,
    me: PlayerId,
    foe: Option<PlayerId>,
    at: Moments,
) -> Fighter {
    let facts = sight.facts;
    let ticks = &facts.ticks;
    let tracks = facts.replay.players.get(&me);
    // The last tick alive: by the tick of the death their hands are empty.
    let before = (at.fire - 1).min(at.death - 1);
    let Some(row) = sight.row(me, before).or_else(|| sight.row(me, at.death)) else {
        return Fighter {
            seat,
            ..Default::default()
        };
    };
    let side = ticks.side(row);
    let weapon = ticks.weapon(row).to_owned();
    let place = tracks
        .and_then(|tracks| tracks.place.at(before))
        .cloned()
        .unwrap_or_default();
    let mates = facts
        .players
        .iter()
        .map(|player| player.steam_id)
        .filter(|player| *player != me && sight.alive(*player, before))
        .filter(|player| sight.side(*player, before) == side);
    let here = ticks.origin(sight.row(me, at.death - 1).unwrap_or(row));
    let mate_distances = mates
        .filter_map(|mate| Some(distance(here, sight.origin(mate, at.death - 1)?)))
        .collect::<Vec<_>>();

    let mut fighter = Fighter {
        seat,
        side,
        at: ticks.origin(row).map(tenth),
        yaw: tenth(ticks.yaw(row)),
        place,
        health: ticks.health(row),
        armor: tracks
            .and_then(|tracks| tracks.armor.at(before))
            .copied()
            .unwrap_or(0),
        speed: ticks
            .velocity(at.sight.and_then(|tick| sight.row(me, tick)).unwrap_or(row))
            .round(),
        hands: hands(sight, me, &weapon, before),
        facing: facing(sight, me, side, at),
        mates: mate_distances.len(),
        nearest_mate: mate_distances
            .into_iter()
            .min_by(f32::total_cmp)
            .map(f32::round),
        weapon,
        ..Default::default()
    };
    (fighter.blind, fighter.blind_by) = blindness(sight, me, side, at);
    if let Some(foe) = foe {
        fighter.off_at_sight = at
            .sight
            .and_then(|tick| sight.off_target(me, foe, tick))
            .map(tenth);
        fighter.off_at_fire = sight.off_target(me, foe, before).map(tenth);
        let from = at.sight.unwrap_or(at.fire - SECOND).min(at.fire);
        let shots = shots_at(sight, me, foe, from, at.death);
        fighter.first_shot = shots.first().map(|(tick, _)| *tick);
        fighter.shots = shots.len();
        fighter.hits = facts
            .bullet_hits
            .iter()
            .filter(|hit| hit.attacker == Some(me) && hit.victim == Some(foe))
            .filter(|hit| (from..=at.death).contains(&hit.tick))
            .count();
        if let Some(top) = steady_gun_speed(&fighter.weapon) {
            fighter.moving_shots = shots
                .iter()
                .filter(|(_, speed)| *speed > top * STEADY)
                .count();
        }
    }
    fighter
}

/// Top speed with guns that need a full stop to shoot straight.
fn steady_gun_speed(weapon: &str) -> Option<f32> {
    Some(match weapon {
        "AK-47" | "Galil AR" => 215.0,
        "M4A4" | "M4A1-S" => 225.0,
        "AUG" | "FAMAS" => 220.0,
        "SG 553" => 210.0,
        "AWP" => 200.0,
        "SSG 08" => 230.0,
        _ => return None,
    })
}

fn hands(sight: &Sight, me: PlayerId, weapon: &str, tick: i32) -> Option<Hands> {
    if weapon == "C4 Explosive" {
        return Some(Hands::Bomb);
    }
    if super::utility::kind_of(weapon).is_some() {
        return Some(Hands::Grenade);
    }
    if !weapon.is_empty() && !is_gun(weapon) {
        return Some(Hands::Knife);
    }
    let replay = &sight.facts.replay;
    let item = (*replay.players.get(&me)?.held.at(tick)?)?;
    let reloading = replay.items[item].reloading.at(tick) == Some(&true);
    let empty = is_gun(weapon) && replay.items[item].clip.at(tick) == Some(&0);
    (reloading || empty).then_some(Hands::Reloading)
}

const PISTOLS: &[&str] = &[
    "Glock-18",
    "USP-S",
    "P2000",
    "P250",
    "Five-SeveN",
    "Tec-9",
    "CZ75-Auto",
    "Dual Berettas",
    "Desert Eagle",
    "R8 Revolver",
];
const LONG_GUNS: &[&str] = &[
    "AK-47", "M4A4", "M4A1-S", "AUG", "SG 553", "FAMAS", "Galil AR", "AWP", "SSG 08", "SCAR-20",
    "G3SG1",
];
const OTHER_GUNS: &[&str] = &[
    "MAC-10",
    "MP9",
    "MP7",
    "MP5-SD",
    "UMP-45",
    "P90",
    "PP-Bizon",
    "XM1014",
    "MAG-7",
    "Nova",
    "Sawed-Off",
    "Negev",
    "M249",
];

pub fn is_gun(weapon: &str) -> bool {
    [PISTOLS, LONG_GUNS, OTHER_GUNS]
        .iter()
        .any(|guns| guns.contains(&weapon))
}

fn blindness(sight: &Sight, me: PlayerId, side: Side, at: Moments) -> (f32, Option<BlindBy>) {
    sight
        .facts
        .blinds
        .iter()
        .filter(|blind| blind.victim == Some(me) && blind.tick < at.death)
        .map(|blind| {
            // A flash that lands during the fight counts from when it lands.
            let since = (at.fire.max(blind.tick) - blind.tick) as f32 / SECOND as f32;
            (blind.duration_seconds - since, blind)
        })
        .filter(|(left, _)| *left > 0.0)
        .max_by(|(left, _), (right, _)| left.total_cmp(right))
        .map_or((0.0, None), |(left, blind)| {
            let by = if blind.attacker == Some(me) {
                BlindBy::Themselves
            } else if blind.attacker_side == side {
                BlindBy::Teammate
            } else {
                BlindBy::Enemy
            };
            (tenth(left), Some(by))
        })
}

/// The most enemies that could see this player and were turned towards them,
/// at the first bullet or at the death.
fn facing(sight: &Sight, me: PlayerId, side: Side, at: Moments) -> usize {
    const TURNED_DEGREES: f32 = 30.0;
    [at.fire, at.death - 1]
        .into_iter()
        .map(|tick| {
            sight
                .facts
                .players
                .iter()
                .map(|player| player.steam_id)
                .filter(|enemy| sight.alive(*enemy, tick) && sight.side(*enemy, tick) != side)
                .filter(|enemy| {
                    sight
                        .off_target(*enemy, me, tick)
                        .is_some_and(|off| off < TURNED_DEGREES)
                })
                .filter(|enemy| sight.clear(*enemy, me, tick))
                .count()
        })
        .max()
        .unwrap_or(0)
}

/// Whether the victim had been hit by the killer shortly before, got out of
/// sight, and then met them again.
pub fn second_try(sight: &Sight, kill: &KillFact, at: Moments) -> bool {
    let Some(opened) = at.sight else { return false };
    let (Some(killer), Some(victim)) = (kill.attacker, kill.victim) else {
        return false;
    };
    let hit = sight.facts.damages.iter().rev().find(|damage| {
        damage.attacker == Some(killer)
            && damage.victim == Some(victim)
            && (opened - 6 * SECOND..opened).contains(&damage.tick)
            && super::utility::damage_kind(&damage.weapon).is_none()
    });
    hit.is_some_and(|hit| {
        (hit.tick..opened)
            .filter(|tick| !sight.clear(victim, killer, *tick))
            .count() as i32
            >= SECOND / 2
    })
}

/// What the rules below look at besides the two fighters.
#[derive(Clone, Copy, Debug, Default)]
pub struct Context {
    pub through_smoke: bool,
    pub through_wall: bool,
    pub second_try: bool,
    pub sight: Option<i32>,
    pub fire: i32,
}

/// Every reason that applies, most telling first. The first one is shown as
/// the reason; it is what would have had to change before the others mattered.
pub fn reasons(me: &Fighter, foe: &Fighter, context: Context) -> Vec<Reason> {
    let mut reasons = Vec::new();
    let mut add = |applies: bool, reason: Reason| {
        if applies {
            reasons.push(reason);
        }
    };
    // The last part of a flash is only a haze.
    add(me.blind >= 1.0, Reason::Flashed);
    add(me.hands.is_some(), Reason::HandsFull);
    add(
        context.through_smoke || context.through_wall,
        Reason::Hidden,
    );
    add(
        me.off_at_fire.is_some_and(|off| off > ON_SCREEN_DEGREES),
        Reason::Unseen,
    );
    add(context.second_try, Reason::SecondTry);
    add(me.health <= 40, Reason::Hurt);
    add(
        PISTOLS.contains(&me.weapon.as_str()) && LONG_GUNS.contains(&foe.weapon.as_str()),
        Reason::Outgunned,
    );
    add(me.facing >= 2, Reason::Outnumbered);
    // Only a surprise when the bullets came right after the corner.
    let surprised = context
        .sight
        .is_some_and(|sight| context.fire - sight <= SECOND);
    add(
        surprised && me.speed >= 120.0 && foe.speed <= 40.0,
        Reason::WalkedIn,
    );
    add(
        me.shots >= 2 && me.moving_shots * 2 >= me.shots,
        Reason::Moving,
    );
    add(
        surprised && me.off_at_sight.is_some_and(|off| off > 15.0),
        Reason::CrosshairOff,
    );
    add(
        me.first_shot.is_some_and(|shot| shot < context.fire),
        Reason::Missed,
    );
    if reasons.is_empty() {
        reasons.push(Reason::Outaimed);
    }
    reasons
}
