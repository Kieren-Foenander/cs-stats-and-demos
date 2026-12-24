//! What a match says about how its player plays: every death with a reason,
//! every round with its odds, money and grenades. One [`MatchInsights`] is
//! made per Demo and kept on disk; pages put many of them together.

pub mod fights;
#[cfg(not(target_family = "wasm"))]
pub mod library;
pub mod odds;
pub mod rounds;
pub mod sight;
pub mod utility;
pub mod view;

use serde::{Deserialize, Serialize};

use crate::duels::Timeline;
use crate::geometry::Mesh;
use crate::match_facts::{KillFact, MatchFacts, PlayerId, Side, round_index_for_tick};
use crate::metrics;
use crate::replay::GrenadeKind;
use fights::{Context, Fighter, Reason};
use rounds::RoundInsight;
use sight::Sight;
use utility::Throw;

/// Raise this when the meaning of anything below changes: stored insights
/// with another version are made again.
pub const INSIGHTS_VERSION: u32 = 1;
const SECOND: i32 = 64;
/// A death is traded when a teammate kills the killer within this time, the
/// same as in Match Reports.
const TRADE_TICKS: i32 = 5 * SECOND;

/// A player's place in [`MatchInsights::players`].
pub type Seat = u8;

pub fn tenth(value: f32) -> f32 {
    (value * 10.0).round() / 10.0
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchInsights {
    pub version: u32,
    pub map: String,
    /// Whether lines of sight could be checked against the map.
    pub geometry: bool,
    /// The Match Report's player.
    pub owner: Seat,
    pub players: Vec<PlayerCard>,
    pub rounds: Vec<RoundInsight>,
    pub kills: Vec<Kill>,
    pub throws: Vec<Throw>,
    pub rank: Option<Rank>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerCard {
    pub steam_id: String,
    pub name: String,
    /// On the same team as the Match Report's player.
    pub friend: bool,
    pub kast: f64,
    pub rating: f64,
    pub adr: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Rank {
    /// 11 is Premier.
    pub kind: i32,
    pub before: i32,
    pub after: i32,
}

/// A death, however it came about.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kill {
    pub round: usize,
    pub tick: i32,
    /// Place in [`RoundInsight::states`] of what it led to. None when the
    /// round had already been decided.
    pub state: Option<usize>,
    pub killer: Option<Fighter>,
    pub victim: Fighter,
    pub weapon: String,
    pub headshot: bool,
    pub through_smoke: bool,
    pub through_wall: bool,
    pub assister: Option<Seat>,
    pub flash_assist: bool,
    pub opening: bool,
    pub distance: f32,
    /// When they could first see each other, and the killer's first bullet.
    pub sight: Option<i32>,
    pub fire: i32,
    pub traded: Option<Trade>,
    /// How far the Match Report's player was from a teammate who died.
    pub witness: Option<f32>,
    pub unused: Vec<GrenadeKind>,
    pub equipment: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct Trade {
    pub by: Seat,
    pub tick: i32,
}

pub struct Seats(Vec<PlayerId>);

impl Seats {
    pub fn of(&self, player: PlayerId) -> Option<Seat> {
        let seat = self.0.iter().position(|other| *other == player)?;
        Seat::try_from(seat).ok()
    }
}

pub fn calculate(facts: &MatchFacts, player: PlayerId, mesh: Option<&Mesh>) -> MatchInsights {
    let timeline = Timeline::new(&facts.ticks);
    let sight = Sight::new(facts, &timeline, mesh);
    let sides = rounds::sides(facts);
    // Spectators and coaches are in the Demo but never on a side.
    let seats = Seats(
        facts
            .players
            .iter()
            .map(|fact| fact.steam_id)
            .filter(|id| sides.iter().any(|round| round.contains_key(id)))
            .collect(),
    );
    let mut kills = kills(&sight, &seats, player);
    let places = utility::Places::new(&sight);
    let mut rounds = Vec::new();
    let mut throws = Vec::new();
    for (index, round) in facts.rounds.iter().enumerate() {
        let in_round = kills
            .iter_mut()
            .filter(|kill| kill.round == round.number)
            .collect::<Vec<_>>();
        rounds.push(rounds::calculate(
            &sight,
            &seats,
            &sides[index],
            round,
            player,
            in_round,
        ));
        throws.extend(utility::throws(&sight, &seats, &places, player, round));
    }
    let friend = |other: PlayerId| {
        let together = sides
            .iter()
            .filter(|round| round.get(&other).is_some() && round.get(&other) == round.get(&player))
            .count();
        let against = sides
            .iter()
            .filter(|round| round.get(&other).is_some() && round.get(&other) != round.get(&player))
            .count();
        together > against
    };
    MatchInsights {
        version: INSIGHTS_VERSION,
        map: facts.map.clone(),
        geometry: mesh.is_some(),
        owner: seats.of(player).unwrap_or(0),
        players: seats
            .0
            .iter()
            .map(|id| {
                let metrics = metrics::calculate(facts, *id);
                PlayerCard {
                    steam_id: id.0.to_string(),
                    name: metrics.name,
                    friend: friend(*id),
                    kast: metrics.kast,
                    rating: metrics.rating,
                    adr: metrics.adr,
                }
            })
            .collect(),
        rounds,
        kills,
        throws,
        rank: facts
            .ranks
            .iter()
            .find(|rank| rank.player == Some(player))
            .map(|rank| Rank {
                kind: rank.kind,
                before: rank.before,
                after: rank.after,
            }),
    }
}

fn kills(sight: &Sight, seats: &Seats, owner: PlayerId) -> Vec<Kill> {
    let facts = sight.facts;
    let mut opened = None;
    let mut facts_in_order = facts.kills.iter().collect::<Vec<_>>();
    facts_in_order.sort_by_key(|kill| kill.tick);
    facts_in_order
        .iter()
        .enumerate()
        .filter_map(|(index, fact)| {
            let round = &facts.rounds[round_index_for_tick(&facts.rounds, fact.tick)?];
            // A player who leaves during the freeze time is reported as dying.
            if round.freeze_end_tick.is_some_and(|live| fact.tick < live) {
                return None;
            }
            let later = &facts_in_order[index + 1..];
            let mut kill = kill(sight, seats, owner, round, fact, later)?;
            if kill.killer.is_some() && opened != Some(kill.round) {
                kill.opening = true;
                opened = Some(kill.round);
            }
            Some(kill)
        })
        .collect()
}

fn kill(
    sight: &Sight,
    seats: &Seats,
    owner: PlayerId,
    round: &crate::match_facts::RoundFact,
    fact: &KillFact,
    later: &[&KillFact],
) -> Option<Kill> {
    let facts = sight.facts;
    let (victim, tick) = (fact.victim?, fact.tick);
    let killer = fact
        .attacker
        .filter(|killer| *killer != victim && fact.attacker_side != fact.victim_side);
    let at = fights::moments(sight, round, fact)
        .filter(|_| killer.is_some())
        .unwrap_or(fights::Moments {
            sight: None,
            fire: tick,
            death: tick,
        });
    let mut me = fights::fighter(sight, seats.of(victim)?, victim, killer, at);
    let mut foe = killer.and_then(|killer| {
        Some(fights::fighter(
            sight,
            seats.of(killer)?,
            killer,
            Some(victim),
            at,
        ))
    });
    let apart = foe
        .as_ref()
        .map_or(0.0, |foe| sight::distance(foe.at, me.at).round());
    me.signs = match (&mut foe, utility::damage_kind(&fact.weapon)) {
        (Some(_), Some(GrenadeKind::Molotov)) => vec![Reason::Fire],
        (Some(_), Some(_)) => vec![Reason::Grenade],
        (Some(foe), None) => {
            let context = |me: Option<PlayerId>, foe: Option<PlayerId>| Context {
                hidden: false,
                second_try: me
                    .zip(foe)
                    .is_some_and(|(me, foe)| fights::second_try(sight, me, foe, at)),
                sight: at.sight,
                fire: at.fire,
                distance: apart,
            };
            foe.signs = fights::signs(foe, &me, context(killer, Some(victim)));
            fights::reasons(fights::signs(
                &me,
                foe,
                Context {
                    hidden: fact.through_smoke || fact.through_wall,
                    ..context(Some(victim), killer)
                },
            ))
        }
        (None, _) if fact.weapon == "planted_c4" => vec![Reason::Bomb],
        (None, _) => vec![Reason::OwnGoal],
    };
    let traded = killer.and_then(|killer| {
        later
            .iter()
            .take_while(|trade| trade.tick - tick <= TRADE_TICKS)
            .find(|trade| {
                trade.victim == Some(killer)
                    && trade.attacker != Some(victim)
                    && trade.attacker_side == fact.victim_side
            })
            .and_then(|trade| {
                Some(Trade {
                    by: seats.of(trade.attacker?)?,
                    tick: trade.tick,
                })
            })
    });
    let witness = (victim != owner
        && sight.alive(owner, tick)
        && sight.side(owner, tick) == fact.victim_side)
        .then(|| {
            let (mine, theirs) = (sight.origin(owner, tick)?, sight.origin(victim, tick - 1)?);
            Some(sight::distance(mine, theirs).round())
        })
        .flatten();
    Some(Kill {
        round: round.number,
        tick,
        state: None,
        distance: apart,
        killer: foe,
        victim: me,
        weapon: fact.weapon.clone(),
        headshot: fact.headshot,
        through_smoke: fact.through_smoke,
        through_wall: fact.through_wall,
        assister: fact.assister.and_then(|assister| seats.of(assister)),
        flash_assist: fact.flash_assist,
        opening: false,
        sight: at.sight,
        fire: at.fire,
        traded,
        witness,
        unused: utility::carried(facts, victim, tick - 1),
        equipment: facts
            .replay
            .players
            .get(&victim)
            .and_then(|tracks| tracks.equipment.at(tick - 1))
            .copied()
            .unwrap_or(0),
    })
}

fn opposite(side: Side) -> Side {
    match side {
        Side::Terrorist => Side::CounterTerrorist,
        Side::CounterTerrorist => Side::Terrorist,
        Side::Unknown => Side::Unknown,
    }
}
