//! Every exchange between the player and one enemy, bullet by bullet.
//!
//! Each bullet is tested twice against the target the shooter was seeing: once
//! along the line the gun pointed and once along the path the bullet took. The
//! difference separates an aiming mistake from an unlucky spread roll.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::ballistics::{self, Vec3, dot};
use crate::geometry::Mesh;
use crate::hitbox::{self, Closest, Pose};
use crate::match_facts::{BulletFact, MatchFacts, PlayerId, Side, round_index_for_tick};
use crate::ticks::TickObservations;

const TICK_RATE: f64 = 64.0;
/// A pause this long between shots at each other starts a new duel.
const DUEL_GAP_TICKS: i32 = 3 * 64;
/// A bullet further than this from every enemy was not aimed at one.
const MAX_TARGET_DEGREES: f64 = 6.0;
/// Extra angle an enemy behind a wall must beat to be picked as the target.
const OCCLUDED_PENALTY_DEGREES: f64 = 3.0;
/// Extra ticks between a shot's recorded view and the matching Demo tick.
/// Measured: of offsets from +2 to -6, this one puts the most confirmed hits
/// on the player model without also inventing hits that never happened.
const VIEW_LAG_TICKS: f64 = 2.0;
/// How far the real body can sit from the posed model. 98% of confirmed hits
/// land within this distance of it.
const POSE_ERROR: f64 = 3.0;
const MAX_TRACE: f32 = 8192.0;

/// Row lookup by player and tick, with positions between ticks.
pub struct Timeline<'a> {
    ticks: &'a TickObservations,
    first_tick: i32,
    rows: BTreeMap<PlayerId, Vec<u32>>,
}

impl<'a> Timeline<'a> {
    pub fn new(ticks: &'a TickObservations) -> Self {
        let tick_range = (0..ticks.len()).map(|index| ticks.tick(index));
        let first_tick = tick_range.clone().min().unwrap_or(0);
        let span = tick_range
            .max()
            .map_or(0, |last| (last - first_tick + 1) as usize);
        let mut rows = BTreeMap::<PlayerId, Vec<u32>>::new();
        for index in 0..ticks.len() {
            rows.entry(ticks.player(index))
                .or_insert_with(|| vec![u32::MAX; span])
                [(ticks.tick(index) - first_tick) as usize] = index as u32;
        }
        Self {
            ticks,
            first_tick,
            rows,
        }
    }

    pub fn row(&self, player: PlayerId, tick: i32) -> Option<usize> {
        let offset = usize::try_from(tick - self.first_tick).ok()?;
        let row = *self.rows.get(&player)?.get(offset)?;
        (row != u32::MAX).then_some(row as usize)
    }

    fn pose(&self, player: PlayerId, tick: f64) -> Option<Pose> {
        let floor = tick.floor();
        let fraction = tick - floor;
        let from = self.row(player, floor as i32)?;
        let to = self.row(player, floor as i32 + 1).unwrap_or(from);
        let mix = |a: f32, b: f32| f64::from(a) + f64::from(b - a) * fraction;
        let (a, b) = (self.ticks.origin(from), self.ticks.origin(to));
        let turn = (f64::from(self.ticks.yaw(to) - self.ticks.yaw(from)) + 540.0).rem_euclid(360.0)
            - 180.0;
        Some(Pose {
            origin: [mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])],
            yaw: f64::from(self.ticks.yaw(from)) + turn * fraction,
            duck: mix(self.ticks.duck_amount(from), self.ticks.duck_amount(to)),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    /// Aimed at the body and hit.
    Hit,
    /// The aim line missed but spread carried the bullet in.
    LuckyHit,
    /// The aim line was on the body and spread carried the bullet off.
    SpreadMiss,
    /// The aim line was off the body.
    AimMiss,
    /// On the body, but the server did not register it, usually a wall.
    Blocked,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerHit {
    pub group: i32,
    pub damage: i32,
    pub distance: f32,
    pub penetrations: i32,
    pub kill: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TracedShot {
    pub tick: i32,
    /// Demo tick, with fraction, of the world the shooter was seeing.
    pub seen_tick: f64,
    #[serde(serialize_with = "as_text")]
    pub shooter: PlayerId,
    pub item: i32,
    pub recoil_index: f32,
    pub speed: f32,
    pub origin: Vec3,
    pub aim: Vec3,
    pub bullet: Vec3,
    /// Total cone the server could have rolled, in degrees.
    pub cone: f64,
    /// Where the bullet stopped on the map, when geometry is loaded.
    pub world_distance: Option<f32>,
    pub target_origin: Vec3,
    pub target_yaw: f64,
    pub target_duck: f64,
    /// Distance from the bullet to the nearest hitbox surface, in units.
    pub miss: f64,
    pub aim_miss: f64,
    pub group: u8,
    pub along: f64,
    /// Aim error at the target, in units right of and above centre mass.
    pub aim_offset: [f64; 2],
    pub verdict: Verdict,
    pub hit: Option<ServerHit>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tally {
    pub shots: usize,
    pub hits: usize,
    pub damage: i32,
    pub spread_misses: usize,
    pub lucky_hits: usize,
    pub aim_misses: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Duel {
    pub id: usize,
    pub round: usize,
    pub start_tick: i32,
    pub end_tick: i32,
    #[serde(serialize_with = "as_text")]
    pub enemy: PlayerId,
    /// `won`, `lost` or `open` when neither died.
    pub outcome: &'static str,
    pub headshot: bool,
    pub distance: f64,
    pub weapon: String,
    pub enemy_weapon: String,
    pub shot_first: bool,
    /// Milliseconds from the player's first shot to the kill.
    pub time_to_kill: Option<f64>,
    pub first_shot_speed: Option<f32>,
    pub mine: Tally,
    pub theirs: Tally,
    pub shots: Vec<TracedShot>,
}

fn as_text<S: serde::Serializer>(id: &PlayerId, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(&id.0)
}

struct Tracer<'a> {
    facts: &'a MatchFacts,
    timeline: &'a Timeline<'a>,
    mesh: Option<&'a Mesh>,
    hits: HashMap<(PlayerId, i32), usize>,
    players: Vec<PlayerId>,
}

impl Tracer<'_> {
    fn trace(&self, shot: &BulletFact) -> Option<(PlayerId, TracedShot)> {
        let shooter = shot.player?;
        let bullet = ballistics::bullet_direction(shot)?;
        let aim = ballistics::aim_direction(shot);
        let origin = shot.origin.map(f64::from);
        let seen_tick =
            f64::from(shot.tick) - f64::from(shot.rewind_ticks.unwrap_or(0.0)) - VIEW_LAG_TICKS;
        let row = self.timeline.row(shooter, shot.tick)?;
        let side = self.facts.ticks.side(row);
        let hit = shot
            .attack_tick
            .and_then(|tick| self.hits.get(&(shooter, tick)))
            .map(|index| &self.facts.bullet_hits[*index]);

        let health_left = |victim: Option<PlayerId>| {
            self.timeline
                .row(victim?, shot.tick - 1)
                .map(|row| self.facts.ticks.health(row))
        };
        let mut best: Option<(f64, PlayerId, Pose, Closest)> = None;
        for &player in &self.players {
            if player == shooter || hit.is_some_and(|hit| hit.victim != Some(player)) {
                continue;
            }
            let Some(row) = self.timeline.row(player, seen_tick.floor() as i32) else {
                continue;
            };
            let enemy = self.facts.ticks.side(row) != side && self.facts.ticks.health(row) > 0;
            if !enemy && hit.is_none() {
                continue;
            }
            let Some(pose) = self.timeline.pose(player, seen_tick) else {
                continue;
            };
            let Some(closest) = hitbox::closest(origin, bullet, pose) else {
                continue;
            };
            if closest.along <= 0.0 {
                continue;
            }
            let mut score = closest.miss.max(0.0).atan2(closest.along).to_degrees();
            if hit.is_none() {
                if score > MAX_TARGET_DEGREES {
                    continue;
                }
                if self.occluded(origin, pose) {
                    score += OCCLUDED_PENALTY_DEGREES;
                }
            }
            if best.is_none_or(|(best, ..)| score < best) {
                best = Some((score, player, pose, closest));
            }
        }
        let (_, target, pose, closest) = best?;
        let aimed = hitbox::closest(origin, aim, pose)?;
        let verdict = match (
            hit.is_some(),
            aimed.miss <= if hit.is_some() { POSE_ERROR } else { 0.0 },
            closest.miss <= 0.0,
        ) {
            (true, true, _) => Verdict::Hit,
            (true, false, _) => Verdict::LuckyHit,
            (false, _, true) => Verdict::Blocked,
            (false, true, false) => Verdict::SpreadMiss,
            (false, false, false) => Verdict::AimMiss,
        };
        Some((
            target,
            TracedShot {
                tick: shot.tick,
                seen_tick,
                shooter,
                item: shot.item_definition.unwrap_or(0),
                recoil_index: shot.recoil_index,
                speed: self.facts.ticks.velocity(row),
                origin,
                aim,
                bullet,
                cone: f64::from(shot.inaccuracy + shot.spread).atan().to_degrees(),
                world_distance: self.mesh.and_then(|mesh| {
                    mesh.closest_hit(shot.origin, bullet.map(|v| v as f32), MAX_TRACE)
                }),
                target_origin: pose.origin,
                target_yaw: pose.yaw,
                target_duck: pose.duck,
                miss: closest.miss,
                aim_miss: aimed.miss,
                group: closest.group,
                along: closest.along,
                aim_offset: aim_offset(origin, aim, pose),
                verdict,
                hit: hit.map(|hit| ServerHit {
                    group: hit.hit_group,
                    damage: health_left(hit.victim)
                        .filter(|health| *health > 0)
                        .map_or(hit.damage, |health| hit.damage.min(health)),
                    distance: hit.distance,
                    penetrations: hit.penetrations,
                    kill: hit.kill,
                }),
            },
        ))
    }

    fn occluded(&self, origin: Vec3, pose: Pose) -> bool {
        let Some(mesh) = self.mesh else { return false };
        [64.0 - 18.0 * pose.duck, 38.0 - 8.0 * pose.duck]
            .into_iter()
            .all(|height| {
                let target = [pose.origin[0], pose.origin[1], pose.origin[2] + height];
                let offset = [0, 1, 2].map(|axis| target[axis] - origin[axis]);
                let distance = dot(offset, offset).sqrt();
                mesh.closest_hit(
                    origin.map(|value| value as f32),
                    offset.map(|value| (value / distance) as f32),
                    distance as f32,
                )
                .is_some_and(|hit| f64::from(hit) < distance - 4.0)
            })
    }
}

/// How far right of and above the target's chest a ray passes.
fn aim_offset(origin: Vec3, aim: Vec3, pose: Pose) -> [f64; 2] {
    let chest = [
        pose.origin[0],
        pose.origin[1],
        pose.origin[2] + 52.0 - 13.0 * pose.duck,
    ];
    let to_chest = [0, 1, 2].map(|axis| chest[axis] - origin[axis]);
    let flat = to_chest[0].hypot(to_chest[1]).max(1.0);
    let distance = dot(to_chest, to_chest) / dot(to_chest, aim).max(1e-6);
    let gap = [0, 1, 2].map(|axis| origin[axis] + aim[axis] * distance - chest[axis]);
    [(gap[0] * to_chest[1] - gap[1] * to_chest[0]) / flat, gap[2]]
}

fn tracer<'a>(
    facts: &'a MatchFacts,
    timeline: &'a Timeline<'a>,
    mesh: Option<&'a Mesh>,
) -> Tracer<'a> {
    Tracer {
        facts,
        timeline,
        mesh,
        hits: facts
            .bullet_hits
            .iter()
            .enumerate()
            .filter_map(|(index, hit)| Some(((hit.attacker?, hit.attack_tick?), index)))
            // The first hit is the target; later ones went through them.
            .rev()
            .collect(),
        players: facts.players.iter().map(|player| player.steam_id).collect(),
    }
}

pub fn calculate(
    facts: &MatchFacts,
    timeline: &Timeline<'_>,
    player: PlayerId,
    mesh: Option<&Mesh>,
) -> Vec<Duel> {
    let tracer = tracer(facts, timeline, mesh);
    let mut exchanges = BTreeMap::<(usize, PlayerId), Exchange>::new();
    for shot in &facts.bullets {
        let Some(round) = round_index_for_tick(&facts.rounds, shot.tick) else {
            continue;
        };
        let Some((target, traced)) = tracer.trace(shot) else {
            continue;
        };
        let enemy = match (traced.shooter == player, target == player) {
            (true, false) => target,
            (false, true) => traced.shooter,
            _ => continue,
        };
        if facts
            .ticks
            .side(timeline.row(player, shot.tick).unwrap_or(0))
            == facts
                .ticks
                .side(timeline.row(enemy, shot.tick).unwrap_or(0))
        {
            continue;
        }
        exchanges
            .entry((round, enemy))
            .or_default()
            .shots
            .push(traced);
    }
    for (index, kill) in facts.kills.iter().enumerate() {
        let enemy = match (kill.attacker, kill.victim) {
            (Some(attacker), Some(victim)) if attacker == player && victim != player => victim,
            (Some(attacker), Some(victim)) if victim == player && attacker != player => attacker,
            _ => continue,
        };
        if let Some(round) = round_index_for_tick(&facts.rounds, kill.tick)
            && kill.attacker_side != kill.victim_side
        {
            exchanges
                .entry((round, enemy))
                .or_default()
                .kills
                .push(index);
        }
    }

    let mut duels = Vec::new();
    for ((round, enemy), exchange) in exchanges {
        for (shots, kill) in exchange.split(facts) {
            if let Some(duel) = assemble(facts, timeline, player, round, enemy, shots, kill) {
                duels.push(duel);
            }
        }
    }
    duels.sort_by_key(|duel| (duel.start_tick, duel.enemy));
    for (id, duel) in duels.iter_mut().enumerate() {
        duel.id = id;
    }
    duels
}

#[derive(Default)]
struct Exchange {
    shots: Vec<TracedShot>,
    kills: Vec<usize>,
}

impl Exchange {
    fn split(self, facts: &MatchFacts) -> Vec<(Vec<TracedShot>, Option<usize>)> {
        let mut parts = Vec::<(Vec<TracedShot>, Option<usize>)>::new();
        for shot in self.shots {
            match parts.last_mut() {
                Some((shots, _))
                    if shot.tick - shots.last().map_or(shot.tick, |last| last.tick)
                        <= DUEL_GAP_TICKS =>
                {
                    shots.push(shot);
                }
                _ => parts.push((vec![shot], None)),
            }
        }
        for kill in self.kills {
            let tick = facts.kills[kill].tick;
            let part = parts.iter_mut().rev().find(|(shots, _)| {
                shots.first().is_some_and(|shot| shot.tick <= tick + 1)
                    && shots
                        .last()
                        .is_some_and(|shot| tick - shot.tick <= DUEL_GAP_TICKS)
            });
            match part {
                Some(part) => part.1 = Some(kill),
                // Grenade and knife kills have no bullets but still ended a duel.
                None => parts.push((Vec::new(), Some(kill))),
            }
        }
        parts
    }
}

fn assemble(
    facts: &MatchFacts,
    timeline: &Timeline<'_>,
    player: PlayerId,
    round: usize,
    enemy: PlayerId,
    shots: Vec<TracedShot>,
    kill: Option<usize>,
) -> Option<Duel> {
    let kill = kill.map(|index| &facts.kills[index]);
    let tally = |shooter: PlayerId| {
        let mut tally = Tally::default();
        for shot in shots.iter().filter(|shot| shot.shooter == shooter) {
            tally.shots += 1;
            if let Some(hit) = &shot.hit {
                tally.hits += 1;
                tally.damage += hit.damage;
            }
            match shot.verdict {
                Verdict::SpreadMiss => tally.spread_misses += 1,
                Verdict::LuckyHit => tally.lucky_hits += 1,
                Verdict::AimMiss => tally.aim_misses += 1,
                Verdict::Hit | Verdict::Blocked => {}
            }
        }
        tally
    };
    let (mine, theirs) = (tally(player), tally(enemy));
    // A stray bullet passing near someone is not a duel.
    if kill.is_none() && mine.hits + theirs.hits == 0 && mine.shots.max(theirs.shots) < 3 {
        return None;
    }
    let first_tick = shots.first().map(|shot| shot.tick);
    let start_tick = first_tick.or(kill.map(|kill| kill.tick))?;
    let end_tick = shots
        .last()
        .map(|shot| shot.tick)
        .into_iter()
        .chain(kill.map(|kill| kill.tick))
        .max()?;
    let weapon_at = |player, tick| {
        timeline
            .row(player, tick)
            .map(|row| facts.ticks.weapon(row).to_owned())
            .unwrap_or_default()
    };
    let my_first = shots.iter().find(|shot| shot.shooter == player);
    let their_first = shots.iter().find(|shot| shot.shooter == enemy);
    let won = kill.is_some_and(|kill| kill.attacker == Some(player));
    let distance = match (
        timeline.pose(player, f64::from(start_tick)),
        timeline.pose(enemy, f64::from(start_tick)),
    ) {
        (Some(a), Some(b)) => {
            let gap = [0, 1, 2].map(|axis| a.origin[axis] - b.origin[axis]);
            dot(gap, gap).sqrt()
        }
        _ => 0.0,
    };
    Some(Duel {
        id: 0,
        round: facts.rounds[round].number,
        start_tick,
        end_tick,
        enemy,
        outcome: match kill {
            Some(_) if won => "won",
            Some(_) => "lost",
            None => "open",
        },
        headshot: kill.is_some_and(|kill| kill.headshot),
        distance,
        weapon: weapon_at(player, my_first.map_or(start_tick, |shot| shot.tick)),
        enemy_weapon: weapon_at(enemy, their_first.map_or(start_tick, |shot| shot.tick)),
        shot_first: match (my_first, their_first) {
            (Some(mine), Some(theirs)) => mine.tick < theirs.tick,
            (mine, _) => mine.is_some(),
        },
        time_to_kill: my_first
            .zip(kill)
            .filter(|_| won)
            .map(|(shot, kill)| f64::from(kill.tick - shot.tick) / TICK_RATE * 1000.0),
        first_shot_speed: my_first.map(|shot| shot.speed),
        mine,
        theirs,
        shots,
    })
}

/// How well the reconstruction agrees with hits the server reported.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Calibration {
    pub hits: usize,
    pub median_direction_error_degrees: f64,
    /// Server-confirmed hits whose reconstructed bullet crosses a hitbox.
    pub hits_on_model: f64,
    /// The same share when targets are not rewound to what the shooter saw.
    pub hits_on_model_without_rewind: f64,
    /// Share landing within three units of the model.
    pub hits_near_model: f64,
    pub hit_group_match: f64,
    /// Shots that cross a hitbox with a clear line but dealt no damage.
    pub phantom_hits: usize,
    pub traced_shots: usize,
}

pub fn calibrate(facts: &MatchFacts, timeline: &Timeline<'_>, mesh: Option<&Mesh>) -> Calibration {
    let tracer = tracer(facts, timeline, mesh);
    let mut errors = Vec::new();
    let (mut on, mut unrewound, mut near, mut group, mut phantom, mut traced) = (0, 0, 0, 0, 0, 0);
    for shot in &facts.bullets {
        let Some((target, result)) = tracer.trace(shot) else {
            continue;
        };
        traced += 1;
        let Some(hit) = &result.hit else {
            let clear = result
                .world_distance
                .is_none_or(|world| f64::from(world) > result.along);
            phantom += usize::from(result.miss < -1.0 && clear);
            continue;
        };
        let actual = facts.bullet_hits[tracer.hits[&(result.shooter, shot.attack_tick.unwrap())]]
            .direction
            .map(f64::from);
        errors.push(
            dot(actual, result.bullet)
                .clamp(-1.0, 1.0)
                .acos()
                .to_degrees(),
        );
        on += usize::from(result.miss <= 0.0);
        near += usize::from(result.miss <= POSE_ERROR);
        group += usize::from(i32::from(result.group) == hit.group);
        unrewound += usize::from(
            timeline
                .pose(target, f64::from(shot.tick))
                .and_then(|pose| hitbox::closest(result.origin, result.bullet, pose))
                .is_some_and(|closest| closest.miss <= 0.0),
        );
    }
    errors.sort_by(f64::total_cmp);
    let share = |count: usize| count as f64 / errors.len().max(1) as f64;
    Calibration {
        hits: errors.len(),
        median_direction_error_degrees: errors.get(errors.len() / 2).copied().unwrap_or(0.0),
        hits_on_model: share(on),
        hits_on_model_without_rewind: share(unrewound),
        hits_near_model: share(near),
        hit_group_match: share(group),
        phantom_hits: phantom,
        traced_shots: traced,
    }
}

/// Side of a player for the viewer: 2 for T, 3 for CT.
pub fn side_number(side: Side) -> u8 {
    match side {
        Side::Terrorist => 2,
        Side::CounterTerrorist => 3,
        Side::Unknown => 0,
    }
}
