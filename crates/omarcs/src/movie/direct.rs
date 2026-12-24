//! Makes a first script for a Highlight, cut like a montage: every shot is
//! somebody doing something, cuts and kills land on the beat, and the music
//! never stops. Nothing explains itself in words. What there is to read is who
//! was killed, "1 vs 2" when the player is alone, and the time that is left,
//! painted on the walls of the map while the last kill is still to come.

use anyhow::{Context, Result};

use super::rig;
use super::script::{
    Camera, Caption, CaptionStyle, ClockStyle, Cue, Enter, HERO, Look, Music, Ramp, Script, Shot,
};
use super::set::{METRE, Set, add, apart};
use super::timing::Clock;
use crate::highlights::Highlight;
use crate::match_facts::{KillFact, PlayerId, RoundFact, Side};
use crate::replay::BombMoment;

const SECOND: i32 = 64;
/// Kills closer together than this stay in one shot.
const RUN: i32 = 7 * SECOND / 2;
/// How long a round lasts after the freeze.
const ROUND: i32 = 115 * SECOND;
/// The clock is on the walls from here on.
const SHORT: i32 = 40 * SECOND;
/// A last kill after at least this long is worth waiting for.
const WAIT: i32 = 7 * SECOND;
/// How long the shots of a wait are, in ticks: shorter and shorter.
const PULSE: [i32; 9] = [88, 80, 72, 64, 60, 56, 52, 48, 44];
/// How many of them a clip in the middle of a montage has time for.
const BRIEF: usize = 5;
/// How much of a wait at least lies between two of its shots.
const SKIP: i32 = 40;
/// How long before the last kill the movie goes back into the player's eyes.
const APPROACH: i32 = 5 * SECOND / 2;

/// What a movie is part of.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Place {
    /// Nothing: it has a beginning and an end of its own.
    #[default]
    Alone,
    /// A montage. Only its first clip has a title and only its last one an
    /// end; the others go straight from their last kill into the next one.
    First,
    Middle,
    Last,
}

impl Place {
    fn opens(self) -> bool {
        matches!(self, Self::Alone | Self::First)
    }

    fn ends(self) -> bool {
        matches!(self, Self::Alone | Self::Last)
    }
}

pub struct Wish {
    pub place: Place,
    pub title: Option<String>,
    pub music: Option<Music>,
    pub look: Look,
    /// The second of the track that belongs on the kill that ends a wait.
    pub drop: Option<f32>,
}

/// A round as this movie sees it.
struct Story<'a> {
    set: &'a Set<'a>,
    round: &'a RoundFact,
    kills: Vec<&'a KillFact>,
    side: Side,
    /// The second of the track that belongs on the last kill after a wait.
    drop: Option<f32>,
    place: Place,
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
            drop: wish.drop.filter(|_| last),
            place: wish.place,
            shots: Vec::new(),
        };
        story.tell(index == 0 && matches!(wish.place, Place::Alone | Place::First));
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
    let title = wish.title.unwrap_or(name);
    if let Some(shot) = shots
        .first_mut()
        .filter(|_| matches!(wish.place, Place::Alone | Place::First))
    {
        shot.caption = Some(Caption {
            text: title.clone(),
            // Without giving away how it ends.
            small: match highlights {
                _ if wish.place == Place::First => String::new(),
                [only] => format!("{place} · Round {}", only.round),
                _ => place.clone(),
            },
            style: CaptionStyle::Title,
            at: None,
        });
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
                if !alone && let Some(shot) = self.versus(before, start) {
                    self.shots.push(shot);
                    alone = true;
                }
                look = self.wait(run[0], before);
                waited = true;
            } else {
                look = self.lead(run[0], before, look);
                if !alone && let Some(shot) = self.versus(look, start) {
                    look = shot.to;
                    self.shots.push(shot);
                    alone = true;
                }
            }
            self.eyes(run, look, last && !waited);
            if let Some(shot) = self.shots.last_mut() {
                shot.enter = Enter::Whip;
                if waited && let Some(second) = self.drop {
                    shot.music = Some(Cue {
                        at: Some(end),
                        lands: Some(second),
                        ..Cue::default()
                    });
                }
            }
            self.impact(run[run.len() - 1], last);
            before = end + 38;
        }
        if self.place.ends() {
            self.close(before);
        }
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
            clock: None,
            xray: None,
            zoom: None,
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

    /// Ticks until the time is up.
    fn left(&self, tick: i32) -> i32 {
        self.first_tick() - 1 + ROUND - tick
    }

    fn planted(&self, before: i32) -> Option<i32> {
        self.moment(None, BombMoment::Planted, self.first_tick(), before)
    }

    /// Where they are, who with, and the name of the movie.
    fn open(&mut self, until: i32, first: bool) {
        // A teammate falling says at once what is going on. Between other clips
        // it only takes the eye off the player.
        let lost = self
            .set
            .facts
            .kills
            .iter()
            .filter(|_| self.place.opens())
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
        if let Some(shot) = self.shots.first_mut() {
            shot.enter = Enter::Flash;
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
        if let Some(shot) = outside {
            let to = shot.to;
            self.shots.push(shot);
            return look.max(to);
        }
        let from = (look - 84).max(before);
        let shot = self.best([
            self.plan(from, look, follow(HERO, None), 1.0, "On the way"),
            self.plan(from, look, tripod(HERO), 1.0, "On the way"),
        ]);
        self.shots.extend(shot);
        look
    }

    /// "1 vs 2": the moment before `until` in which the player is alone for
    /// the first time, slowly.
    fn versus(&self, from: i32, until: i32) -> Option<Shot> {
        const LONG: i32 = 26;
        let from = from.min(until - LONG - 30).max(self.first_tick());
        let enemies = self.alone(from)?;
        let mut shot = self.best([
            self.plan(from, from + LONG, follow(HERO, None), 0.3, "Alone"),
            self.plan(from, from + LONG, tripod(HERO), 0.3, "Alone"),
        ])?;
        shot.caption = Some(punch(&format!("1 vs {enemies}")));
        Some(shot)
    }

    /// The time before the last kill: from the player to whoever is coming and
    /// back, each time a little shorter, with the clock on the walls. What is
    /// between two shots is cut out, never sped up. Returns where the view out
    /// of the eyes may start.
    fn wait(&mut self, kill: &KillFact, before: i32) -> i32 {
        let enemy = kill.victim.unwrap_or_default();
        let who = enemy.0.to_string();
        let end = (kill.tick - APPROACH).max(before);
        let moments = self.moments(enemy, before, end);
        let mut count = 0;
        let mut long = 0;
        let pulse = &PULSE[if self.place.ends() {
            0
        } else {
            PULSE.len() - BRIEF
        }..];
        while count < pulse.len() && long + pulse[count] + SKIP <= end - before {
            long += pulse[count];
            count += 1;
        }
        let Some(turns) = i32::try_from(count).ok().filter(|count| *count > 0) else {
            return before;
        };
        let spare = (end - before - long) / turns;
        let first = self.shots.len();
        let mut now = before;
        for (turn, length) in pulse[..count].iter().copied().enumerate() {
            let from = now + spare;
            // It begins with who is still out there, and ends with the player.
            let hero = (count - turn) % 2 == 1 && turn > 0;
            // Something they do is worth moving the cut for.
            let at = moments
                .iter()
                .copied()
                .find(|tick| (now + length / 2..from + length / 2).contains(tick))
                .filter(|_| !hero)
                .map_or(from, |tick| tick - length / 2);
            let shot = if hero {
                self.still(at, at + length)
            } else {
                self.enemy(&who, at, at + length)
            };
            now = at + length;
            self.shots.extend(shot);
        }
        let timed = self.left(end) <= SHORT && self.planted(end).is_none();
        for shot in &mut self.shots[first..] {
            shot.clock = timed.then_some(ClockStyle::Wall);
            shot.loud = 1.2;
        }
        // The music gets there on time: its build under the wait, its drop on
        // the kill.
        let film = self.shots[first..]
            .iter()
            .map(|shot| Clock::new(shot).length())
            .sum::<f32>()
            + APPROACH as f32 / SECOND as f32;
        if let Some(drop) = self.drop.filter(|drop| *drop >= film)
            && let Some(shot) = self.shots.get_mut(first)
        {
            shot.music = Some(Cue {
                start: Some(drop - film),
                ..Cue::default()
            });
        }
        end
    }

    /// The enemy on their way, from outside.
    fn enemy(&self, who: &str, from: i32, to: i32) -> Option<Shot> {
        self.best([
            self.plan(from, to, follow(who, None), 1.0, "On the way"),
            self.plan(from, to, tripod(who), 1.0, "On the way"),
        ])
    }

    /// The player, on the move or waiting.
    fn still(&self, from: i32, to: i32) -> Option<Shot> {
        let moves = self.gone(self.set.hero, from, to) > 3.0 * METRE;
        let push = Camera::Tripod {
            who: HERO.into(),
            angle: None,
            distance: None,
            height: None,
            fov: None,
            aim: None,
            push: Some(0.4),
        };
        if moves {
            self.best([
                self.plan(from, to, follow(HERO, None), 1.0, "The player"),
                self.plan(from, to, tripod(HERO), 1.0, "The player"),
            ])
        } else {
            self.best([
                self.plan(from, to, push, 1.0, "Waiting"),
                self.plan(from, to, follow(HERO, None), 1.0, "Waiting"),
            ])
        }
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

    fn eyes(&mut self, run: &[&KillFact], from: i32, slow: bool) {
        let end = run[run.len() - 1].tick;
        let note = if run.len() > 1 {
            "The kills as the player saw them"
        } else {
            "The kill as the player saw it"
        };
        let hidden = match run {
            [only] => self.hidden(only),
            _ => None,
        };
        let Some(shot) = self.shot(from, end + 38, Camera::Eyes { who: HERO.into() }, 1.0, note)
        else {
            return;
        };
        if let Some((victim, zoom)) = hidden {
            shot.xray = Some(victim);
            shot.zoom = Some(zoom);
            shot.to = shot.to.min(end + 25);
            shot.ramps = [(end, end + 6, 0.3), (end + 6, end + 25, 0.55)]
                .map(|(from, to, speed)| Ramp { from, to, speed })
                .into();
        } else if slow {
            shot.ramps = vec![Ramp {
                from: end + 1,
                to: end + 26,
                speed: 0.35,
            }];
        }
    }

    /// Whom a kill hit that nobody would see happen, because they were far away
    /// or behind something, and how many times closer it has to be.
    fn hidden(&self, kill: &KillFact) -> Option<(String, f32)> {
        const FAR: f32 = 26.0;
        const PLAIN: f32 = 9.0;
        let victim = kill.victim?;
        let at = |who| Some(self.set.stance(who, kill.tick as f32 - 1.0)?.eyes());
        let away = apart(at(self.set.hero)?, at(victim)?) / METRE;
        let scoped = ["awp", "ssg08", "scar20", "g3sg1"]
            .iter()
            .any(|gun| kill.weapon.contains(gun))
            && !kill.no_scope;
        let covered = kill.through_smoke || kill.through_wall;
        // A scope comes down with the shot, before anybody has fallen.
        let far = if scoped { 1.2 * FAR } else { FAR };
        (covered || kill.no_scope || away > far).then(|| {
            let zoom = if scoped && away <= far {
                1.0
            } else {
                (away / PLAIN).clamp(1.0, 4.0)
            };
            (victim.0.to_string(), zoom)
        })
    }

    /// A kill once more from where it hit, very slowly: the last one along with
    /// the bullet.
    fn impact(&mut self, kill: &KillFact, last: bool) {
        let Some(victim) = kill.victim.map(|victim| victim.0.to_string()) else {
            return;
        };
        let (from, to) = (kill.tick - 5, kill.tick + 18);
        let note = "Where it hit";
        let bullet = Camera::Bullet { tick: kill.tick };
        let shot = self.best([
            self.plan(
                kill.tick - 4,
                kill.tick + 10,
                bullet,
                0.2,
                "With the bullet",
            )
            // There is nothing to see from inside a wall.
            .filter(|_| last && !kill.through_wall),
            self.plan(from, to, follow(&victim, None), 0.3, note),
            self.plan(from, to, tripod(&victim), 0.3, note),
        ]);
        if let Some(mut shot) = shot {
            if last {
                shot.enter = Enter::Flash;
                // Lands as the bullet does.
                shot.caption = match self.kills.len() {
                    5.. => Some("ACE".to_owned()),
                    // One after another they would only count.
                    count @ 3.. if self.place == Place::Alone => Some(format!("{count}K")),
                    _ => None,
                }
                .map(|text| Caption {
                    at: Some(kill.tick),
                    ..punch(&text)
                });
            }
            self.shots.push(shot);
        }
    }

    /// The player afterwards, and how the round ended.
    fn close(&mut self, from: i32) {
        if self.kills.len() < 2 {
            return;
        }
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
            && let Some(shot) = self.best([
                self.plan(from, now, follow(HERO, None), 0.8, "The player"),
                self.plan(from, now, tripod(HERO), 0.8, "The player"),
            ])
        {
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
            // How it begins and how it ends; the rest is nobody doing much.
            for (from, to) in [(began, began + 60), (end - 48, end + 8)] {
                if to - from < end - began {
                    self.shot(from, to, camera.clone(), 1.0, "Defusing");
                }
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
        let shot = self.best([
            self.plan(from, from + 150, away, 1.0, "Won"),
            self.plan(from, from + 150, follow(HERO, None), 1.0, "Won"),
        ]);
        self.shots.extend(shot);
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

    /// How many enemies are left against the player, if the rest of their team
    /// is gone.
    fn alone(&self, tick: i32) -> Option<usize> {
        let enemies = self.enemies(tick);
        (self.died(self.side, tick) == 4 && enemies > 0).then_some(enemies)
    }
}

/// A few words that land with the beat.
fn punch(text: &str) -> Caption {
    Caption {
        text: text.to_owned(),
        small: String::new(),
        style: CaptionStyle::Punch,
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
    fn cuts_a_round_like_a_montage() {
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
            drop: Some(60.0),
            place: Place::Alone,
        };
        let script = direct(&set, "match", &[&highlight], wish).unwrap();
        for kill in KILLS {
            let shown = script
                .shots
                .iter()
                .filter(|shot| matches!(shot.camera, Camera::Eyes { .. }))
                .filter(|shot| (shot.from..=shot.to).contains(&kill));
            assert_eq!(shown.count(), 1, "kill at {kill}");
        }
        // Only an impact goes back in time.
        for shots in script.shots.windows(2) {
            assert!(shots[0].to <= shots[1].from + 1 || shots[1].speed < 0.5);
        }
        for shot in &script.shots {
            if let Camera::Eyes { who } = &shot.camera {
                assert_eq!(who, HERO);
            }
        }
        // The build under the wait, the drop on the last kill, never silence.
        let cues = script
            .shots
            .iter()
            .filter_map(|shot| shot.music.as_ref())
            .collect::<Vec<_>>();
        assert_eq!(cues.len(), 2);
        assert!(cues[0].start.is_some_and(|start| start < 60.0));
        assert_eq!((cues[1].at, cues[1].lands), (Some(4000), Some(60.0)));
        assert!(cues.iter().all(|cue| cue.volume.is_none()));
        // Nothing is sped up, and nothing explains itself.
        assert!(script.shots.iter().all(|shot| shot.speed <= 1.0));
        let words = script
            .shots
            .iter()
            .filter_map(|shot| shot.caption.as_ref())
            .map(|caption| caption.text.as_str())
            .collect::<Vec<_>>();
        assert_eq!(words, ["Player 1", "3K"]);
    }
}
