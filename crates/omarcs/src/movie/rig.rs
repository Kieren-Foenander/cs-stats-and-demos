//! Turns "follow them from the front" into where the camera is in every
//! frame, around the walls of the map.

use anyhow::{Context, Result, bail};
use serde::Serialize;

use super::script::{Camera, ClockStyle, Point, Shot};
use super::set::{METRE, Set, Stance, Vec3, add, angles, apart, between, heading, length, turn};
use super::timing::Clock;
use super::wall::{self, Wall};
use crate::match_facts::PlayerId;

/// Camera places per second of film.
pub const PLACES: f32 = 60.0;
const WIDE: f32 = 16.0 / 9.0;
/// How much people see from bottom to top, in degrees.
const SIGHT: f32 = 73.7;
/// How many of the best cameras are tried for a wall behind them.
const ROLLS: usize = 48;
/// How close to a wall a camera may be, in units.
const WALL: f32 = 9.0;
/// Ticks over which paths are smoothed; people jerk, cameras should not.
const STEADY: f32 = 9.0;

#[derive(Clone, Copy, Debug, Serialize)]
pub struct View {
    pub at: Vec3,
    pub pitch: f32,
    pub yaw: f32,
    pub roll: f32,
    /// From bottom to top, in degrees.
    pub fov: f32,
    /// How far away the picture is sharp, in units.
    pub focus: f32,
    /// How far the lens reaches to each side, in units. Wide open, everything
    /// nearer or further than the focus is a blur.
    pub open: f32,
}

#[derive(Clone, Debug, Default)]
pub struct Take {
    /// Out of whose eyes, by place in the match.
    pub seat: Option<usize>,
    pub views: Vec<View>,
    /// The share of the shot in which those it is about can be seen.
    pub seen: f32,
    /// The camera as it was chosen, with nothing left open.
    pub chosen: Option<Camera>,
    /// Where the clock goes, if it is to be on a wall.
    pub wall: Option<Wall>,
}

/// One person's way through a shot.
struct Walk {
    from: f32,
    places: Vec<Vec3>,
    chests: Vec<Vec3>,
    facing: f32,
}

impl Walk {
    fn new(set: &Set, who: PlayerId, shot: &Shot) -> Result<Self> {
        let margin = 24;
        let from = shot.from - margin;
        let stances = (from..=shot.to + margin)
            .map(|tick| set.stance(who, tick as f32))
            .collect::<Vec<_>>();
        let first = stances
            .iter()
            .flatten()
            .next()
            .copied()
            .with_context(|| format!("{} is not playing in that shot", set.name(Some(who))))?;
        let stances = stances
            .into_iter()
            .scan(first, |last, stance| {
                *last = stance.unwrap_or(*last);
                Some(*last)
            })
            .collect::<Vec<_>>();
        let (sin, cos) = stances.iter().fold((0.0, 0.0), |(sin, cos), stance| {
            let yaw = stance.yaw.to_radians();
            (sin + yaw.sin(), cos + yaw.cos())
        });
        Ok(Self {
            from: from as f32,
            places: steady(&stances, shot.speed, |stance| stance.origin),
            chests: steady(&stances, shot.speed, Stance::chest),
            facing: f32::atan2(sin, cos).to_degrees(),
        })
    }

    fn look(&self, list: &[Vec3], tick: f32) -> Vec3 {
        let at = (tick - self.from).clamp(0.0, (list.len() - 1) as f32);
        let next = (at as usize + 1).min(list.len() - 1);
        between(list[at as usize], list[next], at.fract())
    }

    fn place(&self, tick: f32) -> Vec3 {
        self.look(&self.places, tick)
    }

    fn chest(&self, tick: f32) -> Vec3 {
        self.look(&self.chests, tick)
    }
}

/// Sped up, the same jerks come faster and need more smoothing.
fn steady(stances: &[Stance], speed: f32, of: impl Fn(&Stance) -> Vec3) -> Vec<Vec3> {
    let points = stances.iter().map(of).collect::<Vec<_>>();
    blur(&points, STEADY * speed.max(1.0))
}

fn blur(points: &[Vec3], over: f32) -> Vec<Vec3> {
    let reach = (over * 2.5) as i32;
    (0..points.len() as i32)
        .map(|middle| {
            let mut sum = [0.0; 3];
            let mut weight = 0.0;
            for step in -reach..=reach {
                let near = (middle + step).clamp(0, points.len() as i32 - 1) as usize;
                let share = (-0.5 * (step as f32 / over).powi(2)).exp();
                sum = add(sum, points[near], share);
                weight += share;
            }
            sum.map(|value| value / weight)
        })
        .collect()
}

fn blur_values(values: &[f32], over: f32) -> Vec<f32> {
    let points = values
        .iter()
        .map(|value| [*value, 0.0, 0.0])
        .collect::<Vec<_>>();
    blur(&points, over)
        .into_iter()
        .map(|[value, ..]| value)
        .collect()
}

/// Where the lens is, what it looks at and how far that may be off centre.
struct Aim {
    at: Vec3,
    target: Vec3,
    aside: f32,
    fov: f32,
    open: f32,
}

fn view(aim: Aim) -> View {
    let way = add(aim.target, aim.at, -1.0);
    let [pitch, yaw] = angles(way);
    View {
        at: aim.at,
        pitch,
        yaw: yaw + aim.aside,
        roll: 0.0,
        fov: aim.fov,
        focus: length(way),
        open: aim.open,
    }
}

/// What someone sees, as the camera of a shot.
fn through(set: &Set, who: PlayerId, ticks: &[f32]) -> Vec<View> {
    ticks
        .iter()
        .filter_map(|tick| set.stance(who, *tick))
        .map(|stance| View {
            at: stance.eyes(),
            pitch: stance.pitch,
            yaw: stance.yaw,
            roll: 0.0,
            fov: SIGHT,
            focus: METRE,
            open: 0.0,
        })
        .collect()
}

/// The tick of every camera place of a shot.
fn ticks(clock: &Clock) -> Vec<f32> {
    let count = (clock.length() * PLACES).ceil().max(1.0) as usize + 1;
    (0..count)
        .map(|place| clock.tick(place as f32 / PLACES))
        .collect()
}

pub fn film(set: &Set, shot: &Shot, clock: &Clock) -> Result<Take> {
    let ticks = ticks(clock);
    let mut take = roll(set, shot, &ticks)?;
    if shot.clock == Some(ClockStyle::Wall) && take.wall.is_none() {
        take.wall = wall::find(set, &take.views, &ticks, None);
    }
    Ok(take)
}

fn roll(set: &Set, shot: &Shot, ticks: &[f32]) -> Result<Take> {
    let painted = shot.clock == Some(ClockStyle::Wall);
    let best = |mut takes: Vec<(f32, Take)>| {
        if painted {
            // Of the better cameras, one with a wall behind.
            takes.sort_by(|(a, _), (b, _)| b.total_cmp(a));
            takes.truncate(ROLLS);
            let look = |some: &mut [(f32, Take)]| {
                for (score, take) in some {
                    take.wall = wall::find(set, &take.views, ticks, None);
                    *score += take.wall.map_or(-0.6, |wall| wall.score);
                }
            };
            if cfg!(target_family = "wasm") {
                look(&mut takes);
            } else {
                let hands = std::thread::available_parallelism().map_or(1, usize::from);
                let each = takes.len().div_ceil(hands).max(1);
                std::thread::scope(|scope| {
                    for some in takes.chunks_mut(each) {
                        scope.spawn(|| look(some));
                    }
                });
            }
        }
        takes
            .into_iter()
            .max_by(|(a, _), (b, _)| a.total_cmp(b))
            .map(|(_, take)| take)
            .context("there is no room for that camera")
    };
    match &shot.camera {
        Camera::Eyes { who } => {
            let player = set.player(who)?;
            let seat = set.seat(player)?;
            let wall = painted
                .then(|| wall::find(set, &through(set, player, ticks), ticks, Some(seat)))
                .flatten();
            Ok(Take {
                seat: Some(seat),
                seen: 1.0,
                wall,
                chosen: Some(shot.camera.clone()),
                ..Take::default()
            })
        }
        Camera::Follow {
            who,
            angle,
            distance,
            height,
            drift,
            fov,
        } => {
            let player = set.player(who)?;
            let walk = Walk::new(set, player, shot)?;
            let mut takes = Vec::new();
            for angle in options(
                *angle,
                &[
                    25.0, -25.0, 45.0, -45.0, 75.0, -75.0, 110.0, -110.0, 150.0, -150.0, 180.0,
                ],
            ) {
                for distance in options(*distance, &[1.7, 2.3, 3.2]) {
                    for height in options(*height, &[0.45, 1.1, 1.8]) {
                        for drift in options(*drift, &[-28.0, 28.0]) {
                            let round = Round {
                                angle,
                                distance,
                                height,
                                drift,
                                aim: None,
                                push: 0.0,
                                fov: fov.unwrap_or(42.0),
                                aside: aside(shot, angle, fov.unwrap_or(42.0)),
                            };
                            let views = follow(set, &walk, ticks, &round);
                            let Some(quality) =
                                judge(set, &[(player, &walk)], ticks, &views, distance * METRE)
                            else {
                                continue;
                            };
                            let front = 1.0 - (turn(0.0, angle).abs() - 38.0).abs() / 180.0;
                            let low = 1.0 - (height - 0.7).abs() * 0.25;
                            takes.push((
                                quality.score + 0.35 * front + 0.15 * low,
                                Take {
                                    seat: None,
                                    views,
                                    seen: quality.seen,
                                    chosen: Some(Camera::Follow {
                                        who: who.clone(),
                                        angle: Some(angle),
                                        distance: Some(distance),
                                        height: Some(height),
                                        drift: Some(drift),
                                        fov: Some(round.fov),
                                    }),
                                    ..Take::default()
                                },
                            ));
                        }
                    }
                }
            }
            best(takes)
        }
        Camera::Tripod {
            who,
            angle,
            distance,
            height,
            fov,
            aim,
            push,
        } => {
            let player = set.player(who)?;
            let walk = Walk::new(set, player, shot)?;
            let mut takes = Vec::new();
            for angle in options(
                *angle,
                &[20.0, -20.0, 45.0, -45.0, 80.0, -80.0, 125.0, -125.0],
            ) {
                for distance in options(*distance, &[2.5, 4.0, 6.0]) {
                    for height in options(*height, &[0.25, 1.2, 2.6]) {
                        let fov = fov.unwrap_or(38.0);
                        let Some(views) = tripod(
                            set,
                            &walk,
                            ticks,
                            &Round {
                                angle,
                                distance,
                                height,
                                drift: 0.0,
                                aim: *aim,
                                push: push.unwrap_or(0.0),
                                fov,
                                aside: aside(shot, angle, fov),
                            },
                        ) else {
                            continue;
                        };
                        let Some(quality) =
                            judge(set, &[(player, &walk)], ticks, &views, distance * METRE)
                        else {
                            continue;
                        };
                        let front = 1.0 - (turn(0.0, angle).abs() - 40.0).abs() / 180.0;
                        takes.push((
                            quality.score + 0.3 * front
                                - 0.05 * height
                                - crowded(&walk, ticks, &views, fov),
                            Take {
                                seat: None,
                                views,
                                seen: quality.seen,
                                chosen: Some(Camera::Tripod {
                                    who: who.clone(),
                                    angle: Some(angle),
                                    distance: Some(distance),
                                    height: Some(height),
                                    fov: Some(fov),
                                    aim: *aim,
                                    push: *push,
                                }),
                                ..Take::default()
                            },
                        ));
                    }
                }
            }
            best(takes)
        }
        Camera::Duel { near, far } => {
            let players = [set.player(near)?, set.player(far)?];
            let walks = [
                Walk::new(set, players[0], shot)?,
                Walk::new(set, players[1], shot)?,
            ];
            let mut takes = Vec::new();
            for side in [1.0, -1.0] {
                for (swing, back) in [
                    (16.0, 2.8),
                    (24.0, 2.6),
                    (34.0, 3.0),
                    (18.0, 4.0),
                    (28.0, 4.4),
                    (48.0, 3.4),
                ] {
                    for height in [0.55, 1.2, 1.9] {
                        let views = duel(set, &walks, ticks, side * swing, back, height);
                        let people = [(players[0], &walks[0]), (players[1], &walks[1])];
                        let Some(quality) = judge(set, &people, ticks, &views, back * METRE) else {
                            continue;
                        };
                        takes.push((
                            quality.score - swing * 0.002 - (height - 1.2_f32).abs() * 0.1,
                            Take {
                                seat: None,
                                views,
                                seen: quality.seen,
                                chosen: Some(shot.camera.clone()),
                                ..Take::default()
                            },
                        ));
                    }
                }
            }
            best(takes)
        }
        Camera::Bullet { tick } => bullet(set, *tick, ticks, &shot.camera),
        Camera::Descend { who, height } => {
            let player = set.player(who)?;
            let walk = Walk::new(set, player, shot)?;
            let mut takes = Vec::new();
            for angle in (0..12).map(|step| step as f32 * 30.0) {
                let views = descend(set, &walk, ticks, angle, *height);
                let Some(quality) = judge(set, &[(player, &walk)], ticks, &views, 3.0 * METRE)
                else {
                    continue;
                };
                takes.push((
                    quality.score,
                    Take {
                        seat: None,
                        views,
                        seen: quality.seen,
                        chosen: Some(shot.camera.clone()),
                        ..Take::default()
                    },
                ));
            }
            best(takes)
        }
        Camera::Path { points } => {
            if points.is_empty() {
                bail!("a path needs at least one point");
            }
            Ok(Take {
                seat: None,
                views: ticks.iter().map(|tick| along(points, *tick)).collect(),
                seen: 1.0,
                chosen: Some(shot.camera.clone()),
                ..Take::default()
            })
        }
    }
}

fn options(given: Option<f32>, otherwise: &[f32]) -> Vec<f32> {
    given.map_or_else(|| otherwise.to_vec(), |value| vec![value])
}

struct Round {
    angle: f32,
    distance: f32,
    height: f32,
    drift: f32,
    fov: f32,
    /// How far off the middle they stand, in degrees.
    aside: f32,
    /// How high above the ground to point, in metres, if not at their chest.
    aim: Option<f32>,
    /// How many metres nearer the camera ends up than it starts.
    push: f32,
}

/// Room for words beside someone, or else for where they are going: someone
/// moving left through the picture has more of it in front of them.
fn aside(shot: &Shot, angle: f32, fov: f32) -> f32 {
    let way = angle.to_radians().sin();
    if shot.caption.is_some() || shot.clock == Some(ClockStyle::Big) {
        0.34 * fov * way.signum()
    } else {
        0.13 * fov * way
    }
}

fn follow(set: &Set, walk: &Walk, ticks: &[f32], round: &Round) -> Vec<View> {
    let last = (ticks.len() - 1).max(1) as f32;
    let wanted = ticks
        .iter()
        .enumerate()
        .map(|(place, tick)| {
            let share = place as f32 / last - 0.5;
            let yaw = walk.facing + round.angle + round.drift * share;
            let at = add(walk.place(*tick), heading(yaw), round.distance * METRE);
            (
                walk.chest(*tick),
                add(at, [0.0, 0.0, round.height * METRE], 1.0),
            )
        })
        .collect::<Vec<_>>();
    let aside = round.aside;
    pull_in(set, &wanted)
        .into_iter()
        .zip(&wanted)
        .map(|(at, (target, _))| {
            view(Aim {
                at,
                target: *target,
                aside,
                fov: round.fov,
                open: 1.3,
            })
        })
        .collect()
}

/// Brings a camera nearer to what it looks at where a wall is in the way, and
/// early enough that it never jumps.
fn pull_in(set: &Set, wanted: &[(Vec3, Vec3)]) -> Vec<Vec3> {
    let room = wanted
        .iter()
        .map(|(target, at)| {
            let far = apart(*target, *at).max(1.0);
            let free = set.free(*target, add(*at, add(*at, *target, -1.0), WALL / far));
            (free * (far + WALL) - WALL).clamp(4.0, far) / far
        })
        .collect::<Vec<_>>();
    let near = 24_usize;
    let least = (0..room.len())
        .map(|place| {
            room[place.saturating_sub(near)..(place + near + 1).min(room.len())]
                .iter()
                .copied()
                .fold(1.0, f32::min)
        })
        .collect::<Vec<_>>();
    blur_values(&least, 9.0)
        .into_iter()
        .zip(wanted)
        .map(|(share, (target, at))| between(*target, *at, share))
        .collect()
}

/// How much too close someone comes to a camera to fit in the picture.
fn crowded(walk: &Walk, ticks: &[f32], views: &[View], fov: f32) -> f32 {
    let room = 0.8 * METRE / (fov / 2.0).to_radians().tan();
    let nearest = ticks
        .iter()
        .zip(views)
        .map(|(tick, view)| apart(view.at, walk.chest(*tick)))
        .fold(f32::MAX, f32::min);
    3.0 * (1.0 - nearest / room).max(0.0)
}

fn tripod(set: &Set, walk: &Walk, ticks: &[f32], round: &Round) -> Option<Vec<View>> {
    let Round {
        angle,
        distance,
        height,
        fov,
        aside,
        aim,
        push,
        ..
    } = *round;
    // Where they are a little after the middle, so they come towards it.
    let there = ticks[ticks.len() * 3 / 5];
    let target = walk.chest(there);
    let at = add(
        add(
            walk.place(there),
            heading(walk.facing + angle),
            distance * METRE,
        ),
        [0.0, 0.0, height * METRE],
        1.0,
    );
    // It ends where it was asked to stand, having come from further away.
    let back = add(at, heading(walk.facing + angle), push * METRE);
    if !set.open(target, at)
        || set.room(at, WALL) < WALL
        || (push != 0.0 && (!set.open(at, back) || set.room(back, WALL) < WALL))
    {
        return None;
    }
    let last = (ticks.len() - 1).max(1) as f32;
    Some(
        ticks
            .iter()
            .enumerate()
            .map(|(place, tick)| {
                let at = between(back, at, place as f32 / last);
                view(Aim {
                    at,
                    target: match aim {
                        Some(up) => add(walk.place(*tick), [0.0, 0.0, up * METRE], 1.0),
                        None => walk.chest(*tick),
                    },
                    aside,
                    fov,
                    open: 1.1,
                })
            })
            .collect(),
    )
}

fn duel(
    set: &Set,
    [near, far]: &[Walk; 2],
    ticks: &[f32],
    swing: f32,
    back: f32,
    height: f32,
) -> Vec<View> {
    let wanted = ticks
        .iter()
        .map(|tick| {
            let way = add(far.place(*tick), near.place(*tick), -1.0);
            let yaw = way[1].atan2(way[0]).to_degrees() + 180.0 + swing;
            let at = add(near.place(*tick), heading(yaw), back * METRE);
            (near.chest(*tick), add(at, [0.0, 0.0, height * METRE], 1.0))
        })
        .collect::<Vec<_>>();
    pull_in(set, &wanted)
        .into_iter()
        .zip(ticks)
        .map(|(at, tick)| {
            let [first, second] = [near, far].map(|walk| angles(add(walk.chest(*tick), at, -1.0)));
            let across = turn(first[1], second[1]);
            // Wide enough for both, and never so wide that it bends.
            let half = ((across.abs() + 20.0) / 2.0).min(50.0).to_radians().tan() / WIDE;
            let fov = (2.0 * half.atan().to_degrees()).clamp(20.0, 58.0);
            View {
                at,
                pitch: first[0] + (second[0] - first[0]) * 0.62,
                yaw: first[1] + across * 0.6,
                roll: 0.0,
                fov,
                focus: apart(at, far.chest(*tick)),
                open: 0.45,
            }
        })
        .collect()
}

fn bullet(set: &Set, tick: i32, ticks: &[f32], camera: &Camera) -> Result<Take> {
    let kill = set
        .facts
        .kills
        .iter()
        .find(|kill| kill.tick == tick)
        .with_context(|| format!("nobody was killed at tick {tick}"))?;
    let (attacker, victim) = kill
        .attacker
        .zip(kill.victim)
        .context("that kill has no shooter")?;
    let shooter = set
        .stance(attacker, tick as f32)
        .context("the shooter is gone")?;
    let target = set
        .stance(victim, tick as f32 - 1.0)
        .context("the victim is gone")?;
    let hit = set
        .facts
        .bullet_hits
        .iter()
        .filter(|hit| hit.attacker == Some(attacker) && hit.victim == Some(victim))
        .filter(|hit| (hit.tick - tick).abs() < 8)
        .max_by_key(|hit| (hit.kill, hit.damage));
    let start = shooter.eyes();
    let end = hit.map_or(target.chest(), |hit| {
        add(start, hit.direction, hit.distance)
    });
    let way = add(end, start, -1.0);
    let far = length(way).max(1.0);
    let [pitch, yaw] = angles(way);
    let along = way.map(|value| value / far);
    let side = heading(yaw - 90.0);
    let last = (ticks.len() - 1).max(1) as f32;
    let views = (0..ticks.len())
        .map(|place| {
            let share = place as f32 / last;
            // Away fast, and slower as it gets there.
            let flown = 1.0 - (1.0 - (share * 1.12).min(1.0)).powf(2.4);
            let ahead = 34.0 + (far - 34.0 - 58.0).max(0.0) * flown;
            let beside = 5.0 + 16.0 * share;
            let at = add(
                add(add(start, along, ahead), side, beside),
                [0.0, 0.0, 3.0],
                1.0,
            );
            let look = angles(add(end, at, -1.0));
            View {
                at,
                pitch: look[0] + (pitch - look[0]) * 0.2,
                yaw: look[1] + turn(look[1], yaw) * 0.2,
                roll: 7.0 * (1.0 - share),
                fov: 62.0 - 18.0 * share,
                focus: apart(at, end),
                open: 0.7,
            }
        })
        .collect();
    Ok(Take {
        seat: None,
        views,
        seen: 1.0,
        chosen: Some(camera.clone()),
        ..Take::default()
    })
}

fn descend(set: &Set, walk: &Walk, ticks: &[f32], angle: f32, height: f32) -> Vec<View> {
    let last = (ticks.len() - 1).max(1) as f32;
    let wanted = ticks
        .iter()
        .enumerate()
        .map(|(place, tick)| {
            let share = place as f32 / last;
            let down = 1.0 - (1.0 - share).powf(2.2);
            let up = (height + (1.3 - height) * down) * METRE;
            let out = (height * 0.55 + (2.6 - height * 0.55) * down) * METRE;
            let yaw = walk.facing + angle + 70.0 * (1.0 - down);
            let at = add(walk.place(*tick), heading(yaw), out);
            (walk.chest(*tick), add(at, [0.0, 0.0, up], 1.0))
        })
        .collect::<Vec<_>>();
    let blocked = |(target, at): &(Vec3, Vec3)| !set.open(*target, *at);
    let share = wanted.iter().filter(|pair| blocked(pair)).count() as f32 / wanted.len() as f32;
    let places = if share > 0.35 {
        // Under a roof; there it stays below.
        pull_in(set, &wanted)
    } else {
        wanted.iter().map(|(_, at)| *at).collect()
    };
    places
        .into_iter()
        .zip(&wanted)
        .map(|(at, (target, _))| {
            view(Aim {
                at,
                target: *target,
                aside: 0.0,
                fov: 46.0,
                open: 0.5,
            })
        })
        .collect()
}

fn along(points: &[Point], tick: f32) -> View {
    let after = points
        .iter()
        .position(|point| point.tick as f32 > tick)
        .unwrap_or(points.len());
    let pick = |index: isize| points[index.clamp(0, points.len() as isize - 1) as usize];
    let [a, b, c, d] = [-2, -1, 0, 1].map(|step| pick(after as isize + step));
    let share = ((tick - b.tick as f32) / ((c.tick - b.tick) as f32).max(1.0)).clamp(0.0, 1.0);
    let bend = |p: f32, q: f32, r: f32, s: f32| {
        let t = share;
        0.5 * (2.0 * q
            + (r - p) * t
            + (2.0 * p - 5.0 * q + 4.0 * r - s) * t * t
            + (3.0 * q - p - 3.0 * r + s) * t * t * t)
    };
    let round = |of: fn(&Point) -> f32| {
        let start = of(&b);
        let near = |point: &Point| start + turn(start, of(point));
        bend(near(&a), start, near(&c), near(&d))
    };
    View {
        at: [0, 1, 2].map(|axis| bend(a.at[axis], b.at[axis], c.at[axis], d.at[axis])),
        pitch: round(|point| point.pitch),
        yaw: round(|point| point.yaw),
        roll: round(|point| point.roll),
        fov: bend(a.fov, b.fov, c.fov, d.fov),
        focus: bend(a.focus, b.focus, c.focus, d.focus).max(0.1) * METRE,
        open: bend(a.open, b.open, c.open, d.open).max(0.0),
    }
}

struct Quality {
    score: f32,
    seen: f32,
}

/// How well a camera shows people, or nothing if it goes through a wall.
fn judge(
    set: &Set,
    people: &[(PlayerId, &Walk)],
    ticks: &[f32],
    views: &[View],
    wanted: f32,
) -> Option<Quality> {
    let step = (views.len() / 24).max(1);
    let fallen = ticks.first().map_or(Vec::new(), |from| set.fallen(*from));
    let mut samples = 0.0;
    let mut seen = 0.0;
    let mut close = 0.0;
    let mut crowded = 0.0;
    let mut last: Option<Vec3> = None;
    for (view, tick) in views.iter().zip(ticks).step_by(step) {
        if last.is_some_and(|last| !set.open(last, view.at)) {
            return None;
        }
        last = Some(view.at);
        samples += 1.0;
        let mut shown = 1.0_f32;
        for (player, walk) in people {
            let chest = walk.chest(*tick);
            let head = set
                .stance(*player, *tick)
                .map_or(chest, |stance| add(stance.eyes(), [0.0, 0.0, 2.0], 1.0));
            let parts = [head, chest, add(chest, [0.0, 0.0, -22.0], 1.0)];
            let visible = parts
                .iter()
                .filter(|part| set.sees(view.at, **part))
                .count();
            let visible = if set.smoked(view.at, chest, *tick) {
                0
            } else {
                visible
            };
            shown = shown.min([0.0, 0.3, 0.8, 1.0][visible]);
        }
        seen += shown;
        let nearest = people
            .iter()
            .map(|(_, walk)| apart(view.at, walk.chest(*tick)))
            .fold(f32::MAX, f32::min);
        close += (1.0 - nearest / wanted).clamp(0.0, 1.0);
        if nearest < 26.0 {
            crowded += 1.0;
        }
        for fact in &set.facts.players {
            if people.iter().any(|(player, _)| *player == fact.steam_id)
                || !set.alive(fact.steam_id, *tick as i32)
            {
                continue;
            }
            if set
                .stance(fact.steam_id, *tick)
                .is_some_and(|stance| apart(stance.chest(), view.at) < 40.0)
            {
                crowded += 1.0;
            }
        }
        // Nor through whoever lies there.
        if fallen
            .iter()
            .any(|(since, at)| *since <= *tick && apart(*at, view.at) < 48.0)
        {
            crowded += 3.0;
        }
        if set.room(view.at, WALL) < WALL * 0.4 {
            crowded += 0.5;
        }
    }
    let share = |value: f32| value / samples;
    Some(Quality {
        score: 2.0 * share(seen) - 0.8 * share(close) - 1.2 * share(crowded),
        seen: share(seen),
    })
}
