//! Makes a first script for a Highlight: the story of the round, not a list of
//! kills. Every kill is shown once, as the player saw it. In between it says
//! what somebody who was not there has to know: who was lost, how many are
//! left, where the bomb is and how much time there is. The wait before the
//! last kill is what it is all about, so that stretch runs as it was, without
//! music, from the player to whoever is coming and back.

use anyhow::{Context, Result};

use super::rig;
use super::script::{
    Camera, Caption, CaptionStyle, ClockStyle, Cue, Enter, HERO, Look, Music, Point, Ramp, Script,
    Shot,
};
use super::set::{METRE, Set, Vec3, add, angles, apart, heading};
use super::timing::Clock;
use crate::highlights::Highlight;
use crate::match_facts::{KillFact, PlayerId, RoundFact, Side};
use crate::replay::BombMoment;

const SECOND: i32 = 64;
/// Kills closer together than this stay in one shot.
const RUN: i32 = 7 * SECOND / 2;
/// How long a round lasts after the freeze.
const ROUND: i32 = 115 * SECOND;
/// The clock shows from here on, and is all over the picture from there on.
const SHORT: i32 = 40 * SECOND;
const PRESSING: i32 = 25 * SECOND;
/// A last kill after at least this long is worth waiting for.
const WAIT: i32 = 7 * SECOND;
/// The most of a wait that is shown, before the last seconds of it: by
/// oneself, for the last enemy, and otherwise.
const PATIENCE: [i32; 3] = [15 * SECOND, 10 * SECOND, 5 * SECOND];
/// How long before the last kill the movie goes back into the player's eyes.
const APPROACH: i32 = 3 * SECOND;
const C4: u32 = 49;

pub struct Wish {
    pub title: Option<String>,
    pub music: Option<Music>,
    pub look: Look,
    /// What the music does on the kill that ends the wait.
    pub finale: Option<Cue>,
}

/// A round as this movie sees it.
struct Story<'a> {
    set: &'a Set<'a>,
    round: &'a RoundFact,
    kills: Vec<&'a KillFact>,
    side: Side,
    /// What the music does on the last kill after a wait.
    finale: Cue,
    shots: Vec<Shot>,
}

pub fn direct(set: &Set, match_id: &str, highlights: &[&Highlight], wish: Wish) -> Result<Script> {
    let name = set.name(Some(set.hero)).to_owned();
    let mut shots = Vec::new();
    for (index, highlight) in highlights.iter().enumerate() {
        let round = highlight
            .round
            .checked_sub(1)
            .and_then(|index| set.facts.rounds.get(index))
            .context("that highlight is from another match")?;
        let kills = set
            .facts
            .kills
            .iter()
            .filter(|kill| {
                kill.attacker == Some(set.hero) && highlight.kill_ticks.contains(&kill.tick)
            })
            .collect::<Vec<_>>();
        let last = index + 1 == highlights.len();
        let mut story = Story {
            set,
            round,
            side: kills
                .first()
                .map_or(Side::Unknown, |kill| kill.attacker_side),
            kills,
            finale: wish.finale.clone().filter(|_| last).unwrap_or_else(|| Cue {
                volume: Some(wish.music.as_ref().map_or(1.0, |music| music.volume)),
                fade: Some(0.05),
                ..Cue::default()
            }),
            shots: Vec::new(),
        };
        story.tell(index == 0);
        shots.append(&mut story.shots);
    }
    let what = highlights
        .first()
        .map_or("Highlights", |highlight| match highlight.kills {
            5.. => "ACE",
            4 => "4K",
            3 => "3K",
            2 => "Double kill",
            _ => "One shot",
        });
    let place = map_title(&set.facts.map);
    let title = wish.title.unwrap_or_else(|| name.clone());
    if let Some(caption) = shots.first_mut().and_then(|shot| shot.caption.as_mut()) {
        caption.text.clone_from(&title);
        // Without giving away how it ends.
        caption.small = if let [only] = highlights {
            format!("{place} · Round {}", only.round)
        } else {
            place.clone()
        };
    }
    Ok(Script {
        id: String::new(),
        title,
        subtitle: format!("{what} on {place}"),
        match_id: match_id.to_owned(),
        hero: set.hero.0.to_string(),
        map: set.facts.map.clone(),
        size: [1920, 1080],
        fps: 60,
        look: wish.look,
        music: wish.music,
        shots,
    })
}

pub fn map_title(map: &str) -> String {
    let bare = map.split_once('_').map_or(map, |(_, rest)| rest);
    let mut letters = bare.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

impl Story<'_> {
    fn tell(&mut self, first: bool) {
        let mut runs: Vec<Vec<&KillFact>> = Vec::new();
        for kill in self.kills.clone() {
            match runs.last_mut() {
                Some(run)
                    if run
                        .last()
                        .is_some_and(|before| kill.tick - before.tick <= RUN) =>
                {
                    run.push(kill)
                }
                _ => runs.push(vec![kill]),
            }
        }
        let count = runs.len();
        let mut before = self.first_tick();
        let mut waited = false;
        let mut alone = false;
        for (index, run) in runs.iter().enumerate() {
            let (start, end) = (run[0].tick, run[run.len() - 1].tick);
            // Out of the eyes from here on.
            let mut look = (start - 80).max(before);
            let last = index + 1 == count;
            if index == 0 {
                self.open(look, first);
            } else if last && start - before >= WAIT && !self.shots.is_empty() {
                look = self.wait(run[0], before, !alone);
                waited = true;
                alone = true;
            } else {
                look = self.lead(run[0], before, look);
            }
            self.eyes(run, look, last && !waited);
            if let Some(shot) = self.shots.last_mut().filter(|_| waited) {
                shot.loud = 1.3;
                shot.music = Some(Cue {
                    at: Some(end),
                    ..self.finale.clone()
                });
            }
            if !alone && let Some((enemies, health)) = self.alone(start) {
                alone = true;
                if let Some(shot) = self.shots.last_mut() {
                    shot.caption = Some(note(&format!("1 v {enemies}"), &format!("{health} HP")));
                }
            }
            before = end + 38;
        }
        // Once more from outside, if there was not much else to show.
        if count == 1 && !waited {
            let kill = runs[0][runs[0].len() - 1].tick;
            if let Some(shot) = self.shot(
                kill - 4,
                kill + 8,
                Camera::Bullet { tick: kill },
                0.11,
                "With the last bullet",
            ) {
                shot.enter = Enter::Flash;
            }
        }
        self.close(before);
    }

    fn first_tick(&self) -> i32 {
        self.round.freeze_end_tick.unwrap_or(self.round.start_tick) + 1
    }

    fn last_tick(&self) -> i32 {
        self.round.official_end_tick.max(self.round.end_tick) - 1
    }

    fn shot(
        &mut self,
        from: i32,
        to: i32,
        camera: Camera,
        speed: f32,
        note: &str,
    ) -> Option<&mut Shot> {
        let shot = self.plan(from, to, camera, speed, note)?;
        self.shots.push(shot);
        self.shots.last_mut()
    }

    fn plan(&self, from: i32, to: i32, camera: Camera, speed: f32, note: &str) -> Option<Shot> {
        let (from, to) = (from.max(self.first_tick()), to.min(self.last_tick()));
        (to - from >= 12).then(|| Shot {
            round: self.round.number,
            from,
            to,
            camera,
            speed,
            ramps: Vec::new(),
            enter: Enter::Cut,
            caption: None,
            clock: self.clock(to),
            xray: None,
            mark: None,
            music: None,
            sounds: Vec::new(),
            loud: 1.0,
            note: note.to_owned(),
        })
    }

    /// The first of some shots that shows who it is about, or else the one
    /// that shows them most.
    fn best(&self, shots: impl IntoIterator<Item = Option<Shot>>) -> Option<Shot> {
        let mut best: Option<(f32, Shot)> = None;
        for shot in shots.into_iter().flatten() {
            let seen = rig::film(self.set, &shot, &Clock::new(&shot)).map_or(0.0, |take| take.seen);
            if seen >= 0.85 {
                return Some(shot);
            }
            if best.as_ref().is_none_or(|(most, _)| seen > *most) {
                best = Some((seen, shot));
            }
        }
        best.filter(|(seen, _)| *seen > 0.35).map(|(_, shot)| shot)
    }

    /// The time matters when there is little left, or when the bomb is down.
    fn clock(&self, tick: i32) -> Option<ClockStyle> {
        (self.left(tick) <= SHORT || self.planted(tick).is_some()).then_some(ClockStyle::Small)
    }

    /// Ticks until the time is up.
    fn left(&self, tick: i32) -> i32 {
        self.first_tick() - 1 + ROUND - tick
    }

    fn planted(&self, before: i32) -> Option<i32> {
        self.moment(None, BombMoment::Planted, self.first_tick(), before)
    }

    /// Where they are, who with, and the name of the movie.
    fn open(&mut self, until: i32, first: bool) {
        // A teammate falling says at once what is going on.
        let lost = self
            .set
            .facts
            .kills
            .iter()
            .filter(|kill| kill.victim_side == self.side && kill.attacker_side != self.side)
            .filter(|kill| (until - 5 * SECOND..until - 3 * SECOND / 2).contains(&kill.tick))
            .filter_map(|kill| Some((kill.tick, kill.victim?)))
            .next_back()
            .and_then(|(tick, victim)| {
                let camera = Camera::Duel {
                    near: victim.0.to_string(),
                    far: HERO.into(),
                };
                let shot = self.plan(tick - 32, tick + 96, camera, 1.0, "A teammate falls")?;
                let seen = rig::film(self.set, &shot, &Clock::new(&shot)).ok()?.seen;
                (seen >= 0.8).then_some(shot)
            });
        if let Some(shot) = lost {
            self.shots.push(shot);
        } else if first {
            self.descend(until);
        }
        let from = self
            .shots
            .last()
            .map_or(until - 100, |shot| shot.to.max(until - 100));
        if until - from >= SECOND / 2 || !first {
            let at = if until - from >= SECOND / 2 {
                from
            } else {
                until - 100
            };
            let shot = self.best([
                self.plan(at, until, follow(HERO, None), 1.0, "The player on the move"),
                self.plan(at, until, tripod(HERO), 1.0, "The player on the move"),
            ]);
            self.shots.extend(shot);
        }
        let round = self.round.number;
        if let Some(shot) = self.shots.first_mut() {
            shot.enter = Enter::Fade;
            shot.caption = Some(if first {
                Caption {
                    text: String::new(),
                    small: String::new(),
                    style: CaptionStyle::Title,
                    at: None,
                }
            } else {
                Caption {
                    text: format!("Round {round}"),
                    small: String::new(),
                    style: CaptionStyle::Corner,
                    at: None,
                }
            });
        }
    }

    /// From high above the map down to the player, at whatever moment of the
    /// round there is nothing over their head.
    fn descend(&mut self, until: i32) {
        const LONG: i32 = 3 * SECOND;
        let near = until - 100;
        let sky = |tick: i32| {
            [0, LONG / 2, LONG].iter().all(|after| {
                self.set
                    .stance(self.set.hero, (tick + after) as f32)
                    .is_some_and(|stance| {
                        let up = add(stance.eyes(), [0.0, 0.0, 28.0 * METRE], 1.0);
                        self.set.free(stance.eyes(), up) >= 1.0
                    })
            })
        };
        // Someone on the move is a better sight than someone who waits.
        let start = (self.first_tick()..=near - LONG)
            .step_by(24)
            .filter(|tick| sky(*tick))
            .max_by(|a, b| {
                let worth = |tick| self.gone(self.set.hero, tick, tick + LONG) + 0.02 * tick as f32;
                worth(*a).total_cmp(&worth(*b))
            });
        let note = "The map from above, down to the player";
        let shot = match start {
            Some(start) => {
                let camera = Camera::Descend {
                    who: HERO.into(),
                    height: 28.0,
                };
                self.plan(start, start + LONG, camera, 1.0, note)
            }
            None => self.best([
                self.plan(near - LONG, near, follow(HERO, None), 1.0, "The player"),
                self.plan(near - LONG, near, tripod(HERO), 1.0, "The player"),
            ]),
        };
        self.shots.extend(shot);
    }

    /// How far someone gets between two ticks, in game units.
    fn gone(&self, who: PlayerId, from: i32, to: i32) -> f32 {
        let at = |tick: i32| self.set.stance(who, tick as f32).map(|it| it.origin);
        at(from)
            .zip(at(to))
            .map_or(0.0, |(from, to)| apart(from, to))
    }

    /// What led to a kill. Returns where the view out of the eyes may start.
    fn lead(&mut self, kill: &KillFact, before: i32, look: i32) -> i32 {
        let victim = kill.victim.unwrap_or_default();
        let who = victim.0.to_string();
        // Someone who just got a teammate, or put the bomb down.
        let theirs = self
            .set
            .facts
            .kills
            .iter()
            .rfind(|other| {
                other.attacker == Some(victim)
                    && other.victim_side == self.side
                    && other.tick < kill.tick - 24
                    && other.tick > (kill.tick - 5 * SECOND).max(before)
            })
            .map(|other| (other.tick, "The enemy gets a teammate"))
            .or_else(|| {
                self.moment(
                    Some(victim),
                    BombMoment::Planted,
                    before.max(kill.tick - 5 * SECOND),
                    kill.tick - 24,
                )
                .map(|tick| (tick, "The enemy plants the bomb"))
            });
        let outside = theirs.and_then(|(tick, note)| {
            let (from, to) = ((tick - 96).max(before), tick + 24);
            self.best([
                self.plan(from, to, follow(&who, None), 1.0, note),
                self.plan(from, to, tripod(&who), 1.0, note),
            ])
        });
        let start = outside.as_ref().map_or(look, |shot| shot.from);
        // The way there, in a rush.
        let gap = start - before;
        let mut rushed = false;
        if gap >= 5 * SECOND && self.gone(self.set.hero, before, start) > 9.0 * METRE {
            let film = (gap as f32 / 600.0).clamp(1.5, 3.6);
            let speed = (gap as f32 / SECOND as f32 / film).clamp(2.0, 12.0);
            if let Some(shot) = self.shot(
                before,
                start,
                Camera::Eyes { who: HERO.into() },
                speed,
                "The way to the next one",
            ) {
                shot.loud = 0.3;
                shot.ramps = [(before - 20, before + 50), (start - 50, start + 20)]
                    .map(|(from, to)| Ramp {
                        from,
                        to,
                        speed: 2.0,
                    })
                    .into();
                rushed = true;
            }
        }
        if let Some(shot) = outside {
            let to = shot.to;
            self.shots.push(shot);
            return look.max(to);
        }
        if !rushed {
            let from = (look - 96).max(before);
            let shot = self.best([
                self.plan(from, look, follow(HERO, None), 1.0, "On the way"),
                self.plan(from, look, tripod(HERO), 1.0, "On the way"),
            ]);
            self.shots.extend(shot);
        }
        look
    }

    /// The time before the last kill: no music, no hurry, and nobody knows how
    /// it will end. Returns where the view out of the eyes may start.
    fn wait(&mut self, kill: &KillFact, before: i32, count: bool) -> i32 {
        let silence = self.shots.last().map_or(before, |shot| shot.to) - 37;
        if let Some(shot) = self.shots.last_mut() {
            let tick = silence.max(shot.from);
            shot.music = Some(Cue {
                at: Some(tick),
                volume: Some(0.0),
                fade: Some(0.06),
                ..Cue::default()
            });
        }
        let enemy = kill.victim.unwrap_or_default();
        let who = enemy.0.to_string();
        let end = (kill.tick - APPROACH).max(before);
        let moments = self.moments(enemy, before, end);
        let mut now = before;
        // Who is still out there.
        let left = self.alone(kill.tick - 1);
        if let Some(mut shot) = self.enemy(&who, now, (now + 120).min(end)) {
            if let Some((enemies, health)) = left.filter(|_| count) {
                shot.caption = Some(note(&format!("1 v {enemies}"), &format!("{health} HP")));
            }
            shot.note = "Who is still out there".into();
            now = shot.to;
            self.shots.push(shot);
        }
        // What it is about.
        if end - now > 4 * SECOND
            && let Some(shot) = self.bomb(now, now + 128)
        {
            now = shot.to;
            self.shots.push(shot);
        }
        // From one to the other. What there is too much of goes in between.
        const TURN: i32 = 5 * SECOND / 2;
        let shown = (end - now).min(match (left, self.enemies(kill.tick)) {
            (Some(_), _) => PATIENCE[0],
            (None, 1) => PATIENCE[1],
            _ => PATIENCE[2],
        });
        let turns = (shown / TURN).max(1);
        let length = shown / turns;
        let spare = (end - now - turns * length) / turns;
        for turn in 0..turns {
            let from = now + spare;
            let hero = (turns - turn) % 2 == 0;
            // Something they do is worth moving the cut for.
            let at = moments
                .iter()
                .copied()
                .find(|tick| (now + SECOND / 2..from + length - SECOND / 2).contains(tick))
                .filter(|_| !hero)
                .map_or(from, |tick| (tick - length / 2).clamp(now, from));
            let shot = if turn + 1 == turns && self.near(enemy, at + length) {
                self.through(&who, at, at + length)
            } else if hero {
                self.still(at, at + length)
            } else {
                self.enemy(&who, at, at + length)
            };
            now = at + length;
            self.shots.extend(shot);
        }
        let taken = self.moment(Some(enemy), BombMoment::PickedUp, before, end);
        for shot in &mut self.shots {
            if shot.from < before {
                continue;
            }
            shot.loud = 1.6;
            if let Some(tick) = taken.filter(|tick| (shot.from..shot.to - 32).contains(tick)) {
                shot.caption = Some(Caption {
                    at: Some(tick),
                    ..note("He has the bomb", "")
                });
                shot.loud = 2.0;
            }
        }
        end
    }

    /// Whether someone is close to the player, whatever is between them.
    fn near(&self, who: PlayerId, tick: i32) -> bool {
        self.set
            .stance(self.set.hero, tick as f32)
            .zip(self.set.stance(who, tick as f32))
            .is_some_and(|(hero, other)| apart(hero.origin, other.origin) < 14.0 * METRE)
    }

    /// The enemy on their way, from outside.
    fn enemy(&self, who: &str, from: i32, to: i32) -> Option<Shot> {
        let mut shot = self.best([
            self.plan(from, to, follow(who, None), 1.0, "On the way"),
            self.plan(from, to, tripod(who), 1.0, "On the way"),
        ])?;
        shot.mark = Some(who.to_owned());
        Some(shot)
    }

    /// The player, and what the clock says.
    fn still(&self, from: i32, to: i32) -> Option<Shot> {
        let moves = self.gone(self.set.hero, from, to) > 3.0 * METRE;
        let push = Camera::Tripod {
            who: HERO.into(),
            angle: None,
            distance: None,
            height: None,
            fov: None,
            aim: None,
            push: Some(0.8),
        };
        let mut shot = if moves {
            self.best([
                self.plan(from, to, follow(HERO, None), 1.0, "The player"),
                self.plan(from, to, tripod(HERO), 1.0, "The player"),
            ])
        } else {
            self.best([
                self.plan(from, to, push, 1.0, "Waiting"),
                self.plan(from, to, follow(HERO, None), 1.0, "Waiting"),
            ])
        }?;
        if !moves && self.planted(to).is_none() && self.left(to) <= PRESSING {
            shot.clock = Some(ClockStyle::Big);
        }
        Some(shot)
    }

    /// Both of them, whatever is between.
    fn through(&self, who: &str, from: i32, to: i32) -> Option<Shot> {
        let camera = Camera::Duel {
            near: HERO.into(),
            far: who.to_owned(),
        };
        let mut shot = self.plan(from, to, camera, 1.0, "So close")?;
        shot.xray = Some(who.to_owned());
        Some(shot)
    }

    /// What an enemy does that is worth seeing.
    fn moments(&self, enemy: PlayerId, from: i32, to: i32) -> Vec<i32> {
        let replay = &self.set.facts.replay;
        let mut found = replay
            .bomb_events
            .iter()
            .filter(|event| event.player == Some(enemy) && event.moment != BombMoment::Dropped)
            .map(|event| event.tick)
            .chain(
                replay
                    .grenades
                    .iter()
                    .filter(|grenade| grenade.thrower == Some(enemy))
                    .map(|grenade| grenade.thrown),
            )
            .filter(|tick| (from..to).contains(tick))
            .collect::<Vec<_>>();
        found.sort_unstable();
        found
    }

    /// The bomb and what it means, if it lies somewhere.
    fn bomb(&self, from: i32, to: i32) -> Option<Shot> {
        let replay = &self.set.facts.replay;
        let planted = replay
            .bombs
            .iter()
            .find(|bomb| bomb.from >= self.round.start_tick && bomb.from <= from && bomb.to >= to)
            .map(|bomb| bomb.at);
        let dropped = || {
            let lies = |tick: i32| {
                replay
                    .items
                    .iter()
                    .filter(|item| item.definition == C4 && (item.from..=item.to).contains(&tick))
                    .find_map(|item| {
                        let held = item.holder.at(tick).is_some_and(Option::is_some);
                        let [x, y, z, ..] = *item.lying.at(tick)?;
                        (!held).then_some([x, y, z])
                    })
            };
            lies(from).zip(lies(to)).map(|(_, at)| at)
        };
        let (at, caption) = match planted {
            Some(at) if self.side == Side::CounterTerrorist => {
                (at, note("The bomb is planted", "Kill him, then defuse"))
            }
            Some(at) => (at, note("The bomb is planted", "They have to come")),
            None => {
                let at = dropped()?;
                let small = match self.side {
                    Side::CounterTerrorist if self.left(to) <= SHORT => {
                        "No plant by 0:00 and the round is won"
                    }
                    Side::Terrorist if self.left(to) <= SHORT => {
                        "No plant by 0:00 and the round is lost"
                    }
                    _ => "",
                };
                (at, note("The bomb is here", small))
            }
        };
        let camera = self.beside(at, from, to)?;
        let mut shot = self.plan(from, to, camera, 1.0, "The bomb")?;
        shot.caption = Some(caption);
        Some(shot)
    }

    /// Low over the ground towards something small, from where there is most
    /// room.
    fn beside(&self, at: Vec3, from: i32, to: i32) -> Option<Camera> {
        let target = add(at, [0.0, 0.0, 5.0], 1.0);
        let place = |yaw: f32, back: f32| {
            let there = add(target, heading(yaw), back);
            add(there, [0.0, 0.0, 9.0], 1.0)
        };
        let (_, yaw) = (0..24)
            .map(|step| step as f32 * 15.0)
            .filter(|yaw| self.set.free(place(*yaw, 44.0), target) >= 0.9)
            .map(|yaw| {
                let behind = add(target, heading(yaw + 180.0), 6.0 * METRE);
                let room = self.set.room(place(yaw, 44.0), 24.0) / 24.0;
                (room + self.set.free(target, behind), yaw)
            })
            .max_by(|(a, _), (b, _)| a.total_cmp(b))?;
        let point = |tick: i32, back: f32| {
            let at = place(yaw, back);
            let [pitch, yaw] = angles(add(target, at, -1.0));
            Point {
                tick,
                at,
                // The bomb in the lower half, the place it lies in over it.
                pitch: pitch - 6.0,
                yaw,
                roll: 0.0,
                fov: 46.0,
                focus: back / METRE,
                open: 0.8,
            }
        };
        Some(Camera::Path {
            points: vec![point(from, 44.0), point(to, 34.0)],
        })
    }

    fn eyes(&mut self, run: &[&KillFact], from: i32, slow: bool) {
        let end = run[run.len() - 1].tick;
        let note = if run.len() > 1 {
            "The kills as the player saw them"
        } else {
            "The kill as the player saw it"
        };
        if let Some(shot) = self.shot(from, end + 38, Camera::Eyes { who: HERO.into() }, 1.0, note)
            && slow
        {
            shot.ramps = vec![Ramp {
                from: end + 1,
                to: end + 26,
                speed: 0.35,
            }];
        }
    }

    /// What it was, and how the round ended.
    fn close(&mut self, from: i32) {
        let text = match self.kills.len() {
            5.. => "ACE".to_owned(),
            1 => return,
            count => format!("{count}K"),
        };
        let defused = self.moment(
            Some(self.set.hero),
            BombMoment::Defused,
            from,
            self.last_tick(),
        );
        // The last time they began is the one that counted.
        let began = defused.and_then(|end| {
            self.set
                .facts
                .replay
                .bomb_events
                .iter()
                .filter(|event| event.moment == BombMoment::DefuseStarted)
                .filter(|event| event.player == Some(self.set.hero))
                .map(|event| event.tick)
                .rfind(|tick| (from - SECOND..end).contains(tick))
        });
        let mut now = (from + 80).min(began.unwrap_or(i32::MAX));
        if self.set.alive(self.set.hero, now)
            && let Some(mut shot) = self.best([
                self.plan(from, now, follow(HERO, None), 0.8, "What it was"),
                self.plan(from, now, tripod(HERO), 0.8, "What it was"),
            ])
        {
            shot.caption = Some(Caption {
                text,
                small: String::new(),
                style: CaptionStyle::Punch,
                at: None,
            });
            self.shots.push(shot);
        }
        if let Some((began, end)) = began.zip(defused) {
            let camera = Camera::Tripod {
                who: HERO.into(),
                angle: None,
                distance: Some(2.8),
                height: Some(1.3),
                fov: Some(54.0),
                aim: Some(0.9),
                push: None,
            };
            if let Some(shot) = self.shot(began, end + 6, camera, 4.5, "Defusing") {
                shot.ramps = [(began - 20, began + 56), (end - 60, end + 40)]
                    .map(|(from, to)| Ramp {
                        from,
                        to,
                        speed: 1.0,
                    })
                    .into();
            }
            now = end + 6;
        }
        // Only if it ends soon; nobody wants to watch the time run down.
        let end = self.round.end_tick;
        let won = self.round.winner == self.side;
        if !self.set.alive(self.set.hero, now) || !won || end > now + 6 * SECOND {
            return;
        }
        let from = now.max(end - SECOND / 2);
        let away = Camera::Tripod {
            who: HERO.into(),
            angle: None,
            distance: None,
            height: None,
            fov: Some(50.0),
            aim: None,
            push: Some(-1.0),
        };
        if let Some(mut shot) = self.best([
            self.plan(from, from + 150, away, 1.0, "Won"),
            self.plan(from, from + 150, follow(HERO, None), 1.0, "Won"),
        ]) {
            shot.clock = Some(ClockStyle::Small).filter(|_| defused.is_some());
            shot.caption = Some(note("Round won", ""));
            self.shots.push(shot);
        }
    }

    fn moment(
        &self,
        player: Option<PlayerId>,
        moment: BombMoment,
        from: i32,
        to: i32,
    ) -> Option<i32> {
        self.set
            .facts
            .replay
            .bomb_events
            .iter()
            .find(|event| {
                (player.is_none() || event.player == player)
                    && event.moment == moment
                    && (from..=to).contains(&event.tick)
            })
            .map(|event| event.tick)
    }

    fn died(&self, side: Side, before: i32) -> usize {
        let kills = self.set.facts.kills.iter();
        kills
            .filter(|kill| kill.victim_side == side)
            .filter(|kill| (self.round.start_tick..before).contains(&kill.tick))
            .count()
    }

    fn enemies(&self, tick: i32) -> usize {
        let other = if self.side == Side::Terrorist {
            Side::CounterTerrorist
        } else {
            Side::Terrorist
        };
        5_usize.saturating_sub(self.died(other, tick))
    }

    /// How many enemies are left against the player and how much health the
    /// player has, if the rest of their team is gone.
    fn alone(&self, tick: i32) -> Option<(usize, i32)> {
        let enemies = self.enemies(tick);
        (self.died(self.side, tick) == 4 && enemies > 0)
            .then(|| Some((enemies, self.set.health(self.set.hero, tick)?)))
            .flatten()
    }
}

fn note(text: &str, small: &str) -> Caption {
    Caption {
        text: text.to_owned(),
        small: small.to_owned(),
        style: CaptionStyle::Note,
        at: None,
    }
}

fn follow(who: &str, angle: Option<f32>) -> Camera {
    Camera::Follow {
        who: who.to_owned(),
        angle,
        distance: None,
        height: None,
        drift: None,
        fov: None,
    }
}

fn tripod(who: &str) -> Camera {
    Camera::Tripod {
        who: who.to_owned(),
        angle: None,
        distance: None,
        height: None,
        fov: None,
        aim: None,
        push: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::match_facts::{MatchFacts, PlayerFact};
    use crate::ticks::{TickObservations, TickSample};

    const KILLS: [i32; 3] = [2000, 2100, 4000];

    /// Two quick kills, and a third half a minute later against the last enemy.
    fn facts() -> MatchFacts {
        let rounds = vec![RoundFact {
            number: 1,
            start_tick: 900,
            freeze_end_tick: Some(1000),
            end_tick: 4100,
            official_end_tick: 4500,
            winner: Side::CounterTerrorist,
            ..Default::default()
        }];
        let samples = (900..4500).flat_map(|tick| {
            (1..=4_u64)
                .filter(move |player| {
                    let death = KILLS.get((*player as usize).wrapping_sub(2));
                    death.is_none_or(|death| tick < *death)
                })
                .map(move |player| TickSample {
                    player: PlayerId(player),
                    side: if player == 1 {
                        Side::CounterTerrorist
                    } else {
                        Side::Terrorist
                    },
                    tick,
                    health: 100,
                    origin: [player as f32 * 900.0, tick as f32 / 8.0, 0.0],
                    weapon: "ak47".into(),
                    ..Default::default()
                })
        });
        MatchFacts {
            map: "de_test".into(),
            players: (1..=4)
                .map(|player| PlayerFact {
                    steam_id: PlayerId(player),
                    name: format!("Player {player}"),
                })
                .collect(),
            ticks: TickObservations::from_samples(samples, &rounds),
            kills: (2..)
                .zip(KILLS)
                .map(|(victim, tick)| KillFact {
                    tick,
                    attacker: Some(PlayerId(1)),
                    victim: Some(PlayerId(victim)),
                    attacker_side: Side::CounterTerrorist,
                    victim_side: Side::Terrorist,
                    weapon: "ak47".into(),
                    ..Default::default()
                })
                .collect(),
            rounds,
            damages: vec![],
            blinds: vec![],
            shots: vec![],
            bullets: vec![],
            bullet_hits: vec![],
            tick_rows: 0,
            ranks: vec![],
            replay: Default::default(),
        }
    }

    #[test]
    fn tells_a_round_once_and_makes_the_last_kill_wait() {
        let facts = facts();
        let set = Set::new(&facts, PlayerId(1), None);
        let highlight = Highlight {
            id: "one".into(),
            round: 1,
            start_tick: 1800,
            end_tick: 4100,
            tick_rate: 64,
            labels: vec![],
            kill_ticks: KILLS.to_vec(),
            kills: 3,
            score: 1,
        };
        let wish = Wish {
            title: None,
            music: None,
            look: Look::default(),
            finale: None,
        };
        let script = direct(&set, "match", &[&highlight], wish).unwrap();
        for kill in KILLS {
            let shown = script
                .shots
                .iter()
                .filter(|shot| (shot.from..=shot.to).contains(&kill));
            assert_eq!(shown.count(), 1, "kill at {kill}");
        }
        for shots in script.shots.windows(2) {
            assert!(shots[0].from < shots[1].from && shots[0].to <= shots[1].from + 1);
        }
        for shot in &script.shots {
            if let Camera::Eyes { who } = &shot.camera {
                assert_eq!(who, HERO);
            }
        }
        // Silence from the second kill until the third.
        let cues = script
            .shots
            .iter()
            .filter_map(|shot| shot.music.as_ref())
            .map(|cue| (cue.at, cue.volume))
            .collect::<Vec<_>>();
        assert_eq!(cues, [(Some(2101), Some(0.0)), (Some(4000), Some(1.0))]);
        let enemy = script.shots.iter().filter(|shot| shot.mark.is_some());
        assert!(enemy.count() >= 2);
        let last = script.shots.last().unwrap().caption.as_ref().unwrap();
        assert_eq!(last.text, "Round won");
    }
}
