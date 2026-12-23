//! How likely a side is to win a round from where it stands, learned from
//! the rounds of the player's own Demos.
//!
//! Situations are counted by players alive, bomb and gear. Rare ones say
//! little by themselves, so each count is topped up with a smooth curve
//! fitted to every round: a situation seen often speaks for itself, one seen
//! twice mostly follows the curve.

use std::collections::BTreeMap;

use serde::Serialize;

use super::MatchInsights;
use super::rounds::State;
use crate::match_facts::Side;

/// How many rounds the curve counts for against what was really seen.
const CURVE_WEIGHT: f64 = 15.0;
const FEATURES: usize = 5;

/// Players alive on both sides, bomb planted, and who has the better gear.
type Spot = (u8, u8, bool, i8);

#[derive(Clone, Debug, Default)]
pub struct Odds {
    weights: [f64; FEATURES],
    seen: BTreeMap<Spot, Seen>,
    pub rounds: usize,
}

#[derive(Clone, Copy, Debug, Default)]
struct Seen {
    rounds: u32,
    t_won: u32,
}

/// A chance, and how many rounds reached the same situation.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Chance {
    pub win: f64,
    pub rounds: u32,
}

impl Odds {
    pub fn learn<'a>(matches: impl IntoIterator<Item = &'a MatchInsights>) -> Self {
        let mut samples = Vec::new();
        let mut rounds = 0;
        for round in matches.into_iter().flat_map(|insights| &insights.rounds) {
            if round.winner == Side::Unknown {
                continue;
            }
            rounds += 1;
            for state in &round.states {
                if decided(state).is_none() {
                    samples.push((*state, round.winner == Side::Terrorist));
                }
            }
        }
        let mut seen = BTreeMap::<Spot, Seen>::new();
        for (state, t_won) in &samples {
            let spot = seen.entry(spot(state)).or_default();
            spot.rounds += 1;
            spot.t_won += u32::from(*t_won);
        }
        Self {
            weights: fit(&samples),
            seen,
            rounds,
        }
    }

    /// The chance that the given side wins.
    pub fn of(&self, state: &State, side: Side) -> Chance {
        let (win, rounds) = match decided(state) {
            Some(t_wins) => (f64::from(u8::from(t_wins)), 0),
            None => {
                let seen = self.seen.get(&spot(state)).copied().unwrap_or_default();
                let curve = logistic(&self.weights, &features(state));
                (
                    (f64::from(seen.t_won) + CURVE_WEIGHT * curve)
                        / (f64::from(seen.rounds) + CURVE_WEIGHT),
                    seen.rounds,
                )
            }
        };
        Chance {
            win: if side == Side::CounterTerrorist {
                1.0 - win
            } else {
                win
            },
            rounds,
        }
    }
}

/// Whether the terrorists won, for situations that leave no doubt. With the
/// bomb down, dead terrorists can still win.
fn decided(state: &State) -> Option<bool> {
    match (state.t, state.ct) {
        (_, 0) => Some(true),
        (0, _) if !state.planted => Some(false),
        _ => None,
    }
}

/// How much better the terrorists' gear is per living player, on a scale
/// where doubling it is at most 0.7. The floor keeps pistol rounds even.
fn gear_edge(state: &State) -> f64 {
    let average = |gear: u32, alive: u8| f64::from(gear) / f64::from(alive.max(1)) + 1500.0;
    if state.t == 0 {
        return 0.0;
    }
    (average(state.t_gear, state.t) / average(state.ct_gear, state.ct)).ln()
}

fn spot(state: &State) -> Spot {
    let gear = match gear_edge(state) {
        edge if edge > 0.4 => 1,
        edge if edge < -0.4 => -1,
        _ => 0,
    };
    (state.t, state.ct, state.planted, gear)
}

fn features(state: &State) -> [f64; FEATURES] {
    let players = (f64::from(state.t).max(0.4) / f64::from(state.ct)).ln();
    let planted = f64::from(u8::from(state.planted));
    [1.0, players, planted, players * planted, gear_edge(state)]
}

fn logistic(weights: &[f64; FEATURES], features: &[f64; FEATURES]) -> f64 {
    let sum = weights
        .iter()
        .zip(features)
        .map(|(weight, feature)| weight * feature)
        .sum::<f64>();
    1.0 / (1.0 + (-sum).exp())
}

/// Logistic regression by Newton's method, held back a little so that a few
/// one-sided rounds cannot run away with it.
fn fit(samples: &[(State, bool)]) -> [f64; FEATURES] {
    const HOLD: f64 = 1.0;
    let mut weights = [0.0; FEATURES];
    for _ in 0..12 {
        let mut slope = weights.map(|weight| -HOLD * weight);
        let mut bend = [[0.0; FEATURES]; FEATURES];
        for (index, row) in bend.iter_mut().enumerate() {
            row[index] = HOLD;
        }
        for (state, t_won) in samples {
            let features = features(state);
            let chance = logistic(&weights, &features);
            for a in 0..FEATURES {
                slope[a] += (f64::from(u8::from(*t_won)) - chance) * features[a];
                for b in 0..FEATURES {
                    bend[a][b] += chance * (1.0 - chance) * features[a] * features[b];
                }
            }
        }
        let step = solve(bend, slope);
        for (weight, step) in weights.iter_mut().zip(step) {
            *weight += step;
        }
    }
    weights
}

/// Gaussian elimination. The matrix is positive definite, so no pivoting.
fn solve(mut matrix: [[f64; FEATURES]; FEATURES], mut values: [f64; FEATURES]) -> [f64; FEATURES] {
    for column in 0..FEATURES {
        for row in column + 1..FEATURES {
            let factor = matrix[row][column] / matrix[column][column];
            for other in column..FEATURES {
                matrix[row][other] -= factor * matrix[column][other];
            }
            values[row] -= factor * values[column];
        }
    }
    for row in (0..FEATURES).rev() {
        for other in row + 1..FEATURES {
            values[row] -= matrix[row][other] * values[other];
        }
        values[row] /= matrix[row][row];
    }
    values
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(t: u8, ct: u8, planted: bool) -> State {
        State {
            tick: 0,
            t,
            ct,
            planted,
            t_gear: u32::from(t) * 4500,
            ct_gear: u32::from(ct) * 4500,
        }
    }

    /// Rounds where the side with more players wins 80% of the time.
    fn odds() -> Odds {
        let mut samples = Vec::new();
        for index in 0..400 {
            let favoured = index % 5 != 0;
            samples.push((state(5, 3, false), favoured));
            samples.push((state(3, 5, false), !favoured));
            samples.push((state(4, 4, false), index % 2 == 0));
        }
        let mut seen = BTreeMap::<Spot, Seen>::new();
        for (state, t_won) in &samples {
            let entry = seen.entry(spot(state)).or_default();
            entry.rounds += 1;
            entry.t_won += u32::from(*t_won);
        }
        Odds {
            weights: fit(&samples),
            seen,
            rounds: 400,
        }
    }

    #[test]
    fn common_situations_follow_what_was_seen() {
        let chance = odds().of(&state(5, 3, false), Side::Terrorist);
        assert!((chance.win - 0.8).abs() < 0.02, "{chance:?}");
        assert_eq!(chance.rounds, 400);
        let even = odds().of(&state(4, 4, false), Side::CounterTerrorist);
        assert!((even.win - 0.5).abs() < 0.02, "{even:?}");
    }

    #[test]
    fn rare_situations_follow_the_curve() {
        let odds = odds();
        let unseen = odds.of(&state(5, 1, false), Side::Terrorist);
        assert_eq!(unseen.rounds, 0);
        assert!(unseen.win > 0.8 && unseen.win < 1.0, "{unseen:?}");
    }

    #[test]
    fn a_wiped_out_side_has_lost_unless_its_bomb_is_down() {
        let odds = odds();
        assert_eq!(odds.of(&state(0, 3, false), Side::Terrorist).win, 0.0);
        assert_eq!(odds.of(&state(2, 0, true), Side::Terrorist).win, 1.0);
        assert!(odds.of(&state(0, 1, true), Side::Terrorist).win > 0.0);
    }

    #[test]
    fn both_sides_share_one_chance() {
        let odds = odds();
        let state = state(2, 4, true);
        let sum =
            odds.of(&state, Side::Terrorist).win + odds.of(&state, Side::CounterTerrorist).win;
        assert!((sum - 1.0).abs() < 1e-9);
    }

    /// Learns from every other match and predicts the rest.
    #[test]
    #[ignore = "requires a folder of stored insights in OMARCS_INSIGHTS"]
    fn odds_hold_up_on_matches_they_never_saw() {
        let folder = std::env::var_os("OMARCS_INSIGHTS").expect("OMARCS_INSIGHTS");
        let matches = std::fs::read_dir(folder)
            .expect("folder")
            .filter_map(|file| {
                serde_json::from_slice::<MatchInsights>(&std::fs::read(file.ok()?.path()).ok()?)
                    .ok()
            })
            .collect::<Vec<_>>();
        let part = |odd: usize| {
            matches
                .iter()
                .enumerate()
                .filter(move |(index, _)| index % 2 == odd)
                .map(|(_, insights)| insights)
        };
        let (mut error, mut coin, mut count) = (0.0, 0.0, 0);
        let mut buckets = [(0, 0.0, 0.0); 10];
        for (learn, test) in [(0, 1), (1, 0)] {
            let odds = Odds::learn(part(learn));
            for round in part(test).flat_map(|insights| &insights.rounds) {
                let won = f64::from(u8::from(round.winner == Side::Terrorist));
                for state in round.states.iter().filter(|state| decided(state).is_none()) {
                    let chance = odds.of(state, Side::Terrorist).win;
                    error += (chance - won).powi(2);
                    coin += 0.25;
                    count += 1;
                    let bucket = &mut buckets[((chance * 10.0) as usize).min(9)];
                    *bucket = (bucket.0 + 1, bucket.1 + chance, bucket.2 + won);
                }
            }
        }
        println!(
            "{count} situations, error {:.3}, coin {:.3}",
            error / f64::from(count),
            coin / f64::from(count)
        );
        for (n, chance, won) in buckets {
            let n = f64::from(n);
            println!("said {:.2} was {:.2} ({n})", chance / n, won / n);
            assert!((chance / n - won / n).abs() < 0.08);
        }
        assert!(error < coin * 0.7);
    }
}
