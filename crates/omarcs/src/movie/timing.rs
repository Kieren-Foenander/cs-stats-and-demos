//! When everything in a shot happens, in seconds of film.

use super::script::Shot;
use super::set::RATE;

/// Ticks over which the speed eases into a ramp and out of it.
const EASE: f32 = 10.0;
/// Steps of the table in ticks.
const STEP: f32 = 0.5;
/// The most a cut or a kill moves to land on a beat, in seconds.
const REACH: f32 = 0.42;
/// What a kill needs at least before and after it, in seconds.
const BEFORE: f32 = 0.45;
const AFTER: f32 = 0.35;

pub struct Clock {
    from: f32,
    /// The second of every `STEP` ticks from the start.
    seconds: Vec<f32>,
}

impl Clock {
    pub fn new(shot: &Shot) -> Self {
        let from = shot.from as f32;
        let steps = ((shot.to - shot.from).max(1) as f32 / STEP) as usize;
        let mut seconds = Vec::with_capacity(steps + 1);
        let mut now = 0.0;
        seconds.push(now);
        for step in 0..steps {
            let tick = from + (step as f32 + 0.5) * STEP;
            now += STEP / RATE / speed(shot, tick);
            seconds.push(now);
        }
        Self { from, seconds }
    }

    pub fn length(&self) -> f32 {
        *self.seconds.last().unwrap_or(&0.0)
    }

    pub fn tick(&self, second: f32) -> f32 {
        let after = self.seconds.partition_point(|at| *at <= second);
        if after == 0 {
            return self.from;
        }
        if after == self.seconds.len() {
            return self.from + (after - 1) as f32 * STEP;
        }
        let (low, high) = (self.seconds[after - 1], self.seconds[after]);
        let share = (second - low) / (high - low).max(1e-6);
        self.from + ((after - 1) as f32 + share) * STEP
    }

    pub fn second(&self, tick: f32) -> f32 {
        let at = ((tick - self.from) / STEP).clamp(0.0, (self.seconds.len() - 1) as f32);
        let low = self.seconds[at as usize];
        let high = self.seconds[(at as usize + 1).min(self.seconds.len() - 1)];
        low + (high - low) * at.fract()
    }
}

fn speed(shot: &Shot, tick: f32) -> f32 {
    let ease = |value: f32| {
        let share = value.clamp(0.0, 1.0);
        share * share * (3.0 - 2.0 * share)
    };
    let mut now = shot.speed;
    for ramp in &shot.ramps {
        let into = ease((tick - ramp.from as f32) / EASE + 0.5);
        let out = ease((ramp.to as f32 - tick) / EASE + 0.5);
        now += (ramp.speed - now) * into.min(out);
    }
    now.clamp(0.02, 16.0)
}

fn nearest(beats: &[f32], second: f32) -> Option<f32> {
    beats
        .iter()
        .copied()
        .min_by(|a, b| (a - second).abs().total_cmp(&(b - second).abs()))
        .filter(|beat| (beat - second).abs() <= REACH)
}

fn inside(shot: &Shot, kills: &[i32]) -> impl DoubleEndedIterator<Item = i32> {
    let ticks = shot.from..=shot.to;
    kills
        .iter()
        .copied()
        .filter(move |kill| ticks.contains(kill))
}

/// Moves the beginning of a shot a little so that its first kill lands on a
/// beat. `beats` are in seconds of film and the shot begins at `start`;
/// `first` is the earliest tick it may use.
pub fn land(shot: &mut Shot, start: f32, beats: &[f32], kills: &[i32], first: i32) {
    let Some(kill) = inside(shot, kills).next() else {
        return;
    };
    let lead = Clock::new(shot).second(kill as f32);
    if let Some(beat) = nearest(beats, start + lead) {
        let wanted = (beat - start).max(BEFORE);
        let more = ((wanted - lead) * RATE * shot.speed).round() as i32;
        shot.from = (shot.from - more).clamp(first, kill);
    }
}

/// Moves the end of a shot a little so that the cut lands on a beat.
pub fn part(shot: &mut Shot, start: f32, beats: &[f32], kills: &[i32], last: i32) {
    let length = Clock::new(shot).length();
    if let Some(beat) = nearest(beats, start + length) {
        let more = (beat - start - length) * RATE * shot.speed;
        let least = inside(shot, kills)
            .next_back()
            .map_or(shot.from + 16, |kill| kill + (AFTER * RATE) as i32);
        shot.to = (shot.to + more.round() as i32).clamp(least.min(last), last);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::movie::script::{Camera, Enter, Ramp};

    fn shot(from: i32, to: i32) -> Shot {
        Shot {
            round: 1,
            from,
            to,
            camera: Camera::Eyes { who: "hero".into() },
            speed: 1.0,
            ramps: Vec::new(),
            enter: Enter::Cut,
            caption: None,
            clock: None,
            xray: None,
            mark: None,
            music: None,
            sounds: Vec::new(),
            loud: 1.0,
            note: String::new(),
        }
    }

    #[test]
    fn runs_as_fast_as_the_game() {
        let clock = Clock::new(&shot(640, 768));
        assert!((clock.length() - 2.0).abs() < 1e-3);
        assert!((clock.tick(1.0) - 704.0).abs() < 1e-2);
        assert!((clock.second(704.0) - 1.0).abs() < 1e-3);
    }

    #[test]
    fn slows_down_inside_a_ramp_only() {
        let mut slow = shot(0, 128);
        slow.ramps.push(Ramp {
            from: 64,
            to: 96,
            speed: 0.25,
        });
        let clock = Clock::new(&slow);
        assert!(clock.length() > 2.9 && clock.length() < 3.6);
        assert!((clock.second(40.0) - 0.625).abs() < 1e-3);
        for tick in [10.0, 70.0, 120.0] {
            assert!((clock.tick(clock.second(tick)) - tick).abs() < 0.01);
        }
    }

    #[test]
    fn kills_and_cuts_land_on_beats() {
        let mut shots = vec![shot(1000, 1150), shot(2000, 2100)];
        let beats = (0..20).map(|beat| beat as f32 * 0.5).collect::<Vec<_>>();
        let mut start = 0.0;
        for shot in &mut shots {
            land(shot, start, &beats, &[1100, 2060], 900);
            part(shot, start, &beats, &[1100, 2060], 3000);
            start += Clock::new(shot).length();
        }
        let mut start = 0.0;
        for (shot, kill) in shots.iter().zip([1100.0, 2060.0]) {
            let clock = Clock::new(shot);
            for at in [start + clock.second(kill), start + clock.length()] {
                assert!((at * 2.0 - (at * 2.0).round()).abs() < 0.05, "{at}");
            }
            start += clock.length();
        }
    }
}
