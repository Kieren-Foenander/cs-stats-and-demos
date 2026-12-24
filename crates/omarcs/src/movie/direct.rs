//! Makes a first script for a Highlight, the way a frag movie is cut: set the
//! scene, out of the player's eyes for the kill, the best ones again from
//! somewhere else, and the other side of the story in between.

use anyhow::{Context, Result};

use super::script::{Camera, Caption, CaptionStyle, Enter, HERO, Look, Music, Ramp, Script, Shot};
use super::set::{METRE, Set, add, apart};
use crate::highlights::Highlight;
use crate::match_facts::{KillFact, PlayerId, RoundFact, Side};
use crate::replay::BombMoment;

const SECOND: i32 = 64;
/// Kills closer together than this stay in one shot.
const RUN: i32 = 7 * SECOND / 2;

pub struct Wish {
    pub title: Option<String>,
    pub music: Option<Music>,
    pub look: Look,
}

/// A round as this movie sees it.
struct Story<'a> {
    set: &'a Set<'a>,
    round: &'a RoundFact,
    kills: Vec<&'a KillFact>,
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
        let mut story = Story {
            set,
            round,
            kills,
            shots: Vec::new(),
        };
        story.tell(index == 0, index + 1 == highlights.len());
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
        caption.small = if highlights.len() == 1 {
            format!("{what} on {place}")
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
    fn tell(&mut self, first: bool, last: bool) {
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
        for (index, run) in runs.iter().enumerate() {
            let (start, end) = (run[0].tick, run[run.len() - 1].tick);
            let final_run = index + 1 == count;
            // Out of the eyes from here on.
            let mut look = (start - 80).max(self.first_tick());
            if index == 0 && first {
                self.open(look);
            } else {
                look = self.lead(run[0], before, look, index);
            }
            self.eyes(run, look, final_run);
            self.again(run, index, final_run);
            before = end + SECOND;
        }
        self.close(before, last);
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
        let (from, to) = (from.max(self.first_tick()), to.min(self.last_tick()));
        if to - from < 12 {
            return None;
        }
        self.shots.push(Shot {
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
            mark: None,
            music: None,
            sounds: Vec::new(),
            loud: 1.0,
            note: note.to_owned(),
        });
        self.shots.last_mut()
    }

    /// From high above the map down to the player, at whatever moment of the
    /// round there is nothing over their head, then alongside.
    fn open(&mut self, until: i32) {
        const LONG: i32 = 7 * SECOND / 2;
        let near = until - 3 * SECOND / 2;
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
        let gone = |tick: i32| {
            let at = |tick: i32| {
                self.set
                    .stance(self.set.hero, tick as f32)
                    .map(|it| it.origin)
            };
            at(tick)
                .zip(at(tick + LONG))
                .map_or(0.0, |(from, to)| apart(from, to))
        };
        let start = (self.first_tick()..=near - LONG)
            .step_by(24)
            .filter(|tick| sky(*tick))
            .max_by(|a, b| (gone(*a) + 0.02 * *a as f32).total_cmp(&(gone(*b) + 0.02 * *b as f32)))
            .unwrap_or(near - LONG);
        if let Some(shot) = self.shot(
            start,
            start + LONG,
            Camera::Descend {
                who: HERO.into(),
                height: 28.0,
            },
            1.0,
            "The map from above, down to the player",
        ) {
            shot.enter = Enter::Fade;
            shot.caption = Some(Caption {
                text: String::new(),
                small: String::new(),
                style: CaptionStyle::Title,
                at: None,
            });
        }
        self.shot(
            near,
            until,
            follow(HERO, None),
            0.8,
            "The player on the move",
        );
    }

    /// What led to a kill. Returns where the view out of the eyes may start.
    fn lead(&mut self, kill: &KillFact, before: i32, look: i32, index: usize) -> i32 {
        let mut look = look;
        let victim = kill.victim.unwrap_or_default();
        let who = victim.0.to_string();
        let mut told = false;
        // The enemy's last kill, out of their eyes.
        let theirs = self
            .set
            .facts
            .kills
            .iter()
            .rfind(|other| {
                other.attacker == Some(victim)
                    && other.tick < kill.tick
                    && other.tick > (kill.tick - 3 * SECOND).max(before)
            })
            .map(|other| other.tick);
        if let Some(at) = theirs {
            let name = self.set.name(Some(victim)).to_owned();
            if let Some(shot) = self.shot(
                at - 50,
                at + 14,
                Camera::Eyes { who: who.clone() },
                1.0,
                "The enemy gets a teammate",
            ) {
                shot.enter = Enter::Whip;
                shot.caption = Some(Caption {
                    text: name,
                    small: String::new(),
                    style: CaptionStyle::Corner,
                    at: None,
                });
            }
            look = look.max(at + 26);
            told = true;
        } else if let Some(at) = self.moment(
            victim,
            BombMoment::Planted,
            kill.tick - 4 * SECOND,
            kill.tick,
        ) {
            if let Some(shot) = self.shot(
                at - 100,
                at - 6,
                tripod(&who),
                1.0,
                "The enemy plants the bomb",
            ) {
                shot.enter = Enter::Whip;
            }
            told = true;
        }
        // Alone against the rest.
        if let Some((since, enemies)) = self.alone(before, kill.tick) {
            let text = format!("1 VS {enemies}");
            let from = if told {
                (look - 24).max(since)
            } else {
                look - 90
            };
            let speed = if told { 0.3 } else { 0.7 };
            if let Some(shot) = self.shot(from, look, follow(HERO, None), speed, "Last one alive") {
                shot.caption = Some(Caption {
                    text,
                    small: String::new(),
                    style: CaptionStyle::Punch,
                    at: None,
                });
            }
            told = true;
        }
        if !told {
            let camera = if index % 2 == 0 {
                follow(HERO, None)
            } else {
                tripod(HERO)
            };
            if let Some(shot) = self.shot(
                (look - 110).max(before),
                look,
                camera,
                1.0,
                "On the way to the next one",
            ) {
                shot.enter = Enter::Whip;
            }
        }
        look
    }

    fn eyes(&mut self, run: &[&KillFact], from: i32, last: bool) {
        let end = run[run.len() - 1].tick;
        let ramps = vec![Ramp {
            from: end + 1,
            to: end + if last { 26 } else { 18 },
            speed: 0.3,
        }];
        let note = if run.len() > 1 {
            "The kills as the player saw them"
        } else {
            "The kill as the player saw it"
        };
        if let Some(shot) = self.shot(from, end + 38, Camera::Eyes { who: HERO.into() }, 1.0, note)
        {
            shot.ramps = ramps;
        }
    }

    /// The last kill of a run once more, from somewhere else.
    fn again(&mut self, run: &[&KillFact], index: usize, last: bool) {
        let kill = run[run.len() - 1];
        let victim = kill.victim.unwrap_or_default().0.to_string();
        if last {
            if let Some(shot) = self.shot(
                kill.tick - 4,
                kill.tick + 8,
                Camera::Bullet { tick: kill.tick },
                0.11,
                "With the last bullet",
            ) {
                shot.enter = Enter::Flash;
            }
            return;
        }
        // Past the player onto the enemy, or the enemy from close by.
        let camera = if index % 2 == 0 {
            Camera::Duel {
                near: HERO.into(),
                far: victim,
            }
        } else {
            tripod(&victim)
        };
        if let Some(shot) = self.shot(
            kill.tick - 24,
            kill.tick + 34,
            camera,
            0.45,
            "The same kill from outside",
        ) {
            shot.enter = Enter::Flash;
        }
    }

    /// What it was, and how the round ended.
    fn close(&mut self, from: i32, last: bool) {
        let text = match self.kills.len() {
            5.. => "ACE".to_owned(),
            1 => return,
            count => format!("{count}K"),
        };
        let defused = self.moment(self.set.hero, BombMoment::Defused, from, self.last_tick());
        let dead = !self.set.alive(self.set.hero, from + 90);
        if !dead {
            let end = defused.map_or(from + 90, |at| (from + 90).min(at - 4 * SECOND));
            if let Some(shot) =
                self.shot(end - 90, end, follow(HERO, Some(20.0)), 0.6, "What it was")
            {
                shot.caption = Some(Caption {
                    text,
                    small: String::new(),
                    style: CaptionStyle::Punch,
                    at: None,
                });
            }
        }
        if let Some(at) = defused {
            if let Some(shot) = self.shot(
                at - 5 * SECOND / 2,
                at + SECOND / 6,
                Camera::Tripod {
                    who: HERO.into(),
                    angle: None,
                    distance: Some(2.7),
                    height: Some(1.3),
                    fov: Some(60.0),
                    aim: Some(0.55),
                    push: None,
                },
                1.0,
                "Defusing to win the round",
            ) {
                shot.enter = Enter::Whip;
            }
        } else if last && !dead {
            self.shot(
                from + 90,
                from + 90 + 2 * SECOND,
                tripod(HERO),
                0.8,
                "Walking away",
            );
        }
    }

    fn moment(&self, player: PlayerId, moment: BombMoment, from: i32, to: i32) -> Option<i32> {
        self.set
            .facts
            .replay
            .bomb_events
            .iter()
            .find(|event| {
                event.player == Some(player)
                    && event.moment == moment
                    && (from..=to).contains(&event.tick)
            })
            .map(|event| event.tick)
    }

    /// Since when the player was the last of their team, if that happened
    /// after `from`, and how many enemies were left then.
    fn alone(&self, from: i32, to: i32) -> Option<(i32, usize)> {
        let side = self.kills.first()?.attacker_side;
        let died = |of: Side| {
            self.set
                .facts
                .kills
                .iter()
                .filter(move |kill| {
                    kill.victim_side == of && kill.tick >= self.round.start_tick && kill.tick < to
                })
                .map(|kill| kill.tick)
                .collect::<Vec<_>>()
        };
        let team = died(side);
        let since = *team.last()?;
        let enemies = 5_usize.checked_sub(
            died(if side == Side::Terrorist {
                Side::CounterTerrorist
            } else {
                Side::Terrorist
            })
            .len(),
        )?;
        (team.len() == 4 && since >= from - 2 * SECOND && enemies >= 2).then_some((since, enemies))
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
