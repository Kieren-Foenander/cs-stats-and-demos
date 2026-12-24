//! Match Facts from a file of columns, as the Blood parser writes them: `dump.rs`
//! the other way round. With this whatever Rust works out of the facts can go on
//! from what Blood has read.

use std::collections::BTreeMap;

use anyhow::{Context, Result, ensure};

use crate::columns::{Columns, Number};
use crate::match_facts::{
    BlindFact, BulletFact, BulletHitFact, DamageFact, KillFact, MatchFacts, PlayerFact, PlayerId,
    RankFact, RoundFact, ShotFact, Side,
};
use crate::replay::smoke::Cloud;
use crate::replay::{
    BombEvent, BombMoment, Charm, Fire, Flame, Grenade, GrenadeKind, Item, Look, Paint,
    PlantedBomb, PlayerTracks, Purchase, Replay, Sound, Sticker, Track, definition_name,
};
use crate::ticks::TickObservations;

/// Makes something of every row in a group of columns. Each field says how it is
/// read, and has a column of its own name.
macro_rules! rows {
    ($columns:ident, $group:literal, $count:expr, $kind:ident { $($field:ident: $read:ident),* $(,)? }) => {{
        let count = $count;
        $(let mut $field = $columns.$read(concat!($group, ".", stringify!($field)), count)?.into_iter();)*
        (0..count)
            .map(|_| $kind { $($field: $field.next().expect("as many as there are rows")),* })
            .collect::<Vec<_>>()
    }};
}

pub fn facts(columns: &Columns<'_>) -> Result<MatchFacts> {
    let one = |mut all: Vec<String>| all.pop().unwrap_or_default();
    Ok(MatchFacts {
        map: one(columns.text("match.map", 1)?),
        tick_rows: columns.number::<u64>("match.tick_rows", 1)?[0] as usize,
        players: rows!(
            columns,
            "players",
            columns.count("players.steam_id")?,
            PlayerFact {
                steam_id: somebody,
                name: text,
            }
        ),
        rounds: rows!(
            columns,
            "rounds",
            columns.count("rounds.number")?,
            RoundFact {
                number: size,
                start_tick: number,
                freeze_end_tick: some,
                end_tick: number,
                official_end_tick: number,
                winner: side,
                reason: text,
            }
        ),
        kills: rows!(
            columns,
            "kills",
            columns.count("kills.tick")?,
            KillFact {
                weapon: text,
                tick: number,
                attacker: player,
                victim: player,
                assister: player,
                attacker_side: side,
                victim_side: side,
                headshot: flag,
                through_smoke: flag,
                through_wall: flag,
                no_scope: flag,
                attacker_blind: flag,
                flash_assist: flag,
            }
        ),
        damages: rows!(
            columns,
            "damages",
            columns.count("damages.tick")?,
            DamageFact {
                tick: number,
                attacker: player,
                victim: player,
                attacker_side: side,
                victim_side: side,
                weapon: text,
                health_damage: number,
            }
        ),
        blinds: rows!(
            columns,
            "blinds",
            columns.count("blinds.tick")?,
            BlindFact {
                tick: number,
                attacker: player,
                victim: player,
                attacker_side: side,
                victim_side: side,
                duration_seconds: number,
            }
        ),
        shots: rows!(
            columns,
            "shots",
            columns.count("shots.tick")?,
            ShotFact {
                tick: number,
                player: player,
                side: side,
                weapon: text,
            }
        ),
        bullets: rows!(
            columns,
            "bullets",
            columns.count("bullets.tick")?,
            BulletFact {
                tick: number,
                player: player,
                item_definition: some,
                origin: vector,
                angles: vector,
                seed: some,
                inaccuracy: number,
                spread: number,
                recoil_index: number,
                attack_tick: some,
                rewind_ticks: some,
            }
        ),
        bullet_hits: rows!(
            columns,
            "bullet_hits",
            columns.count("bullet_hits.tick")?,
            BulletHitFact {
                tick: number,
                attacker: player,
                victim: player,
                attack_tick: some,
                direction: vector,
                distance: number,
                penetrations: number,
                hit_group: number,
                damage: number,
                kill: flag,
            }
        ),
        ranks: rows!(
            columns,
            "ranks",
            columns.count("ranks.player")?,
            RankFact {
                player: player,
                kind: number,
                before: number,
                after: number,
                wins: number,
            }
        ),
        ticks: ticks(columns)?,
        replay: replay(columns)?,
    })
}

fn ticks(columns: &Columns<'_>) -> Result<TickObservations> {
    let count = columns.count("ticks.tick")?;
    let weapons = columns.text("ticks.weapon_names", columns.count("ticks.weapon_names")?)?;
    let weapon = columns.number::<u16>("ticks.weapon", count)?;
    ensure!(
        weapon
            .iter()
            .all(|weapon| usize::from(*weapon) < weapons.len()),
        "a weapon without a name"
    );
    let mut spotted_start = Vec::with_capacity(count + 1);
    let mut seen = 0;
    spotted_start.push(0);
    for others in columns.number::<u8>("ticks.spotted_count", count)? {
        seen += u32::from(others);
        spotted_start.push(seen);
    }
    Ok(TickObservations {
        tick: columns.number("ticks.tick", count)?,
        round_index: columns.number("ticks.round", count)?,
        player: columns.somebody("ticks.player", count)?,
        side: columns.side("ticks.side", count)?,
        health: columns.number("ticks.health", count)?,
        origin_x: columns.number("ticks.x", count)?,
        origin_y: columns.number("ticks.y", count)?,
        origin_z: columns.number("ticks.z", count)?,
        pitch: columns.number("ticks.pitch", count)?,
        yaw: columns.number("ticks.yaw", count)?,
        duck_amount: columns.number("ticks.duck", count)?,
        velocity: columns.number("ticks.velocity", count)?,
        shots_fired: columns.number("ticks.shots_fired", count)?,
        weapon,
        weapons,
        spotted_start,
        spotted_ids: columns.somebody("ticks.spotted_by", seen as usize)?,
    })
}

fn replay(columns: &Columns<'_>) -> Result<Replay> {
    let count = columns.count("tracks.player")?;
    let tracks = rows!(
        columns,
        "tracks",
        count,
        PlayerTracks {
            armor: numbers,
            helmet: flags,
            kit: flags,
            money: numbers,
            spent: numbers,
            equipment: numbers,
            flashes: numbers,
            scoped: flags,
            zoom: numbers,
            walking: flags,
            airborne: flags,
            place: texts,
            carried: carried,
            held: held,
            punch: vectors,
            push: vectors,
        }
    );
    Ok(Replay {
        looks: looks(columns)?,
        players: columns
            .somebody("tracks.player", count)?
            .into_iter()
            .zip(tracks)
            .collect(),
        items: items(columns)?,
        grenades: grenades(columns)?,
        fires: fires(columns)?,
        bombs: rows!(
            columns,
            "bombs",
            columns.count("bombs.from")?,
            PlantedBomb {
                from: number,
                to: number,
                site: letter,
                at: vector,
                angles: vector,
                seconds: number,
            }
        ),
        bomb_events: rows!(
            columns,
            "bomb_events",
            columns.count("bomb_events.tick")?,
            BombEvent {
                tick: number,
                moment: moment,
                player: player,
            }
        ),
        purchases: rows!(
            columns,
            "purchases",
            columns.count("purchases.tick")?,
            Purchase {
                tick: number,
                player: player,
                item: text,
                cost: number,
                refunded: flag,
            }
        ),
        sounds: rows!(
            columns,
            "sounds",
            columns.count("sounds.tick")?,
            Sound {
                tick: number,
                name: number,
                player: player,
                at: place,
            }
        ),
    })
}

fn looks(columns: &Columns<'_>) -> Result<BTreeMap<PlayerId, Look>> {
    let count = columns.count("looks.player")?;
    let [t, ct] = ["T", "CT"].map(|side| columns.text(&format!("looks.model.{side}"), count));
    let models = t?.into_iter().zip(ct?).map(|(t, ct)| {
        let models = [("T", t), ("CT", ct)];
        models
            .into_iter()
            .filter(|(_, model)| !model.is_empty())
            .collect()
    });
    let mut models = models.collect::<Vec<BTreeMap<_, _>>>().into_iter();
    let looks = rows!(
        columns,
        "looks",
        count,
        Rest {
            gloves: some,
            glove_paint: paint,
            crosshair: text,
            left_handed: flag,
            viewmodel: vector,
            color: number,
        }
    );
    struct Rest {
        gloves: Option<u32>,
        glove_paint: Option<Paint>,
        crosshair: String,
        left_handed: bool,
        viewmodel: [f32; 4],
        color: i32,
    }
    let looks = looks.into_iter().map(|rest| Look {
        model: models.next().unwrap_or_default(),
        gloves: rest.gloves,
        glove_paint: rest.glove_paint,
        crosshair: rest.crosshair,
        left_handed: rest.left_handed,
        viewmodel: rest.viewmodel,
        color: rest.color,
    });
    Ok(columns
        .somebody("looks.player", count)?
        .into_iter()
        .zip(looks)
        .collect())
}

fn items(columns: &Columns<'_>) -> Result<Vec<Item>> {
    let count = columns.count("items.definition")?;
    let stickers = rows!(
        columns,
        "stickers",
        columns.count("stickers.slot")?,
        Sticker {
            slot: number,
            place: number,
            kit: number,
            wear: number,
            offset: vector,
            rotation: number,
        }
    );
    let mut stickers = cut(stickers, columns.number("items.stickers", count)?)?.into_iter();
    let mut definitions = columns.number("items.definition", count)?.into_iter();
    let rests = rows!(
        columns,
        "items",
        count,
        Rest {
            paint: paint,
            stat_trak: some,
            charm: charm,
            name_tag: text,
            first_owner: player,
            holder: players,
            clip: numbers,
            reserve: numbers,
            reloading: flags,
            silenced: flags,
            lying: vectors,
            from: number,
            to: number,
        }
    );
    struct Rest {
        paint: Option<Paint>,
        stat_trak: Option<u32>,
        charm: Option<Charm>,
        name_tag: String,
        first_owner: Option<PlayerId>,
        holder: Track<Option<PlayerId>>,
        clip: Track<u32>,
        reserve: Track<i32>,
        reloading: Track<bool>,
        silenced: Track<bool>,
        lying: Track<[f32; 6]>,
        from: i32,
        to: i32,
    }
    Ok(rests
        .into_iter()
        .map(|rest| {
            let definition = definitions.next().unwrap_or_default();
            Item {
                definition,
                name: definition_name(definition),
                paint: rest.paint,
                stat_trak: rest.stat_trak,
                stickers: stickers.next().unwrap_or_default(),
                charm: rest.charm,
                name_tag: rest.name_tag,
                first_owner: rest.first_owner,
                holder: rest.holder,
                clip: rest.clip,
                reserve: rest.reserve,
                reloading: rest.reloading,
                silenced: rest.silenced,
                lying: rest.lying,
                from: rest.from,
                to: rest.to,
            }
        })
        .collect())
}

fn grenades(columns: &Columns<'_>) -> Result<Vec<Grenade>> {
    let count = columns.count("grenades.kind")?;
    let points = columns.count("grenades.path.tick")?;
    let path = columns.number("grenades.path.tick", points)?.into_iter();
    let path = path.zip(columns.vector("grenades.path", points)?);
    let path = path.map(|(tick, [x, y, z])| (tick, x, y, z)).collect();
    let paths = cut(path, columns.number("grenades.path.points", count)?)?;
    let bounces = columns.number(
        "grenades.bounces.tick",
        columns.count("grenades.bounces.tick")?,
    )?;
    let bounces = cut(bounces, columns.number("grenades.bounces", count)?)?;
    let rests = rows!(
        columns,
        "grenades",
        count,
        Rest {
            kind: grenade,
            thrower: player,
            thrown: number,
            origin: vector,
            velocity: vector,
            popped: some,
            position: vector,
            ended: number,
            cloud: cloud,
        }
    );
    struct Rest {
        kind: GrenadeKind,
        thrower: Option<PlayerId>,
        thrown: i32,
        origin: [f32; 3],
        velocity: [f32; 3],
        popped: Option<i32>,
        position: [f32; 3],
        ended: i32,
        cloud: Option<Cloud>,
    }
    Ok(rests
        .into_iter()
        .zip(paths.into_iter().zip(bounces))
        .map(|(rest, (path, bounces))| Grenade {
            kind: rest.kind,
            thrower: rest.thrower,
            thrown: rest.thrown,
            origin: rest.origin,
            velocity: rest.velocity,
            path,
            bounces,
            popped: rest.popped,
            position: rest.position,
            ended: rest.ended,
            cloud: rest.cloud,
            // Only the events of a Demo call it by that.
            entity: 0,
        })
        .collect())
}

fn fires(columns: &Columns<'_>) -> Result<Vec<Fire>> {
    let count = columns.count("fires.from")?;
    let flames = rows!(
        columns,
        "flames",
        columns.count("flames.from")?,
        Flame {
            at: vector,
            from: number,
            to: number,
        }
    );
    let flames = cut(flames, columns.number("fires.flames", count)?)?.into_iter();
    let throwers = columns.player("fires.thrower", count)?.into_iter();
    let from = columns.number("fires.from", count)?.into_iter();
    let to = columns.number("fires.to", count)?.into_iter();
    Ok(throwers
        .zip(from.zip(to))
        .zip(flames)
        .map(|((thrower, (from, to)), flames)| Fire {
            thrower,
            from,
            to,
            flames,
        })
        .collect())
}

/// Cuts a list that has the values of many owners behind each other.
fn cut<T>(values: Vec<T>, counts: Vec<u32>) -> Result<Vec<Vec<T>>> {
    let all = counts.iter().map(|count| *count as usize).sum::<usize>();
    ensure!(
        all == values.len(),
        "{} values instead of {all}",
        values.len()
    );
    let mut values = values.into_iter();
    Ok(counts
        .into_iter()
        .map(|count| values.by_ref().take(count as usize).collect())
        .collect())
}

/// Ways to read `count` values that start in the column `name`.
impl Columns<'_> {
    fn count(&self, name: &str) -> Result<usize> {
        let column = self
            .by_name
            .get(name)
            .with_context(|| format!("no column {name}"))?;
        Ok(column.count)
    }

    fn number<T: Number>(&self, name: &str, count: usize) -> Result<Vec<T>> {
        let column = self
            .by_name
            .get(name)
            .with_context(|| format!("no column {name}"))?;
        ensure!(column.kind == T::KIND, "column {name} has another type");
        ensure!(
            column.count == count,
            "column {name} has {} values, not {count}",
            column.count
        );
        Ok(T::read(&column.bytes))
    }

    fn text(&self, name: &str, count: usize) -> Result<Vec<String>> {
        let column = self
            .by_name
            .get(name)
            .with_context(|| format!("no column {name}"))?;
        ensure!(column.kind == b't', "column {name} has another type");
        ensure!(
            column.count == count,
            "column {name} has {} values, not {count}",
            column.count
        );
        let (ends, text) = column.bytes.split_at(count * 4);
        let mut from = 0;
        u32::read(ends)
            .into_iter()
            .map(|end| {
                let words = text.get(from..end as usize);
                from = end as usize;
                let words = words.with_context(|| format!("column {name} is damaged"))?;
                Ok(String::from_utf8_lossy(words).into_owned())
            })
            .collect()
    }

    /// Reads bytes that stand for something else.
    fn told<T>(&self, name: &str, count: usize, read: fn(u8) -> Option<T>) -> Result<Vec<T>> {
        let all = self
            .number::<u8>(name, count)?
            .into_iter()
            .map(read)
            .collect::<Option<_>>();
        all.with_context(|| format!("column {name} is damaged"))
    }

    fn some<T: Number>(&self, name: &str, count: usize) -> Result<Vec<Option<T>>> {
        let known = self.flag(&format!("{name}.known"), count)?.into_iter();
        let values = self.number(name, count)?.into_iter();
        Ok(known
            .zip(values)
            .map(|(known, value)| known.then_some(value))
            .collect())
    }

    fn size(&self, name: &str, count: usize) -> Result<Vec<usize>> {
        Ok(self
            .number::<u32>(name, count)?
            .into_iter()
            .map(|size| size as usize)
            .collect())
    }

    fn vector<const N: usize>(&self, name: &str, count: usize) -> Result<Vec<[f32; N]>> {
        let values = self.number(name, count * N)?;
        Ok(values.as_chunks().0.to_vec())
    }

    fn flag(&self, name: &str, count: usize) -> Result<Vec<bool>> {
        self.told(name, count, |value| (value < 2).then_some(value == 1))
    }

    fn side(&self, name: &str, count: usize) -> Result<Vec<Side>> {
        self.told(name, count, |value| Some(Side::from_team_num(value.into())))
    }

    fn letter(&self, name: &str, count: usize) -> Result<Vec<char>> {
        self.told(name, count, |value| Some(char::from(value)))
    }

    fn grenade(&self, name: &str, count: usize) -> Result<Vec<GrenadeKind>> {
        self.told(name, count, |value| {
            use GrenadeKind::*;
            [Smoke, Flash, He, Molotov, Incendiary, Decoy]
                .get(usize::from(value))
                .copied()
        })
    }

    fn moment(&self, name: &str, count: usize) -> Result<Vec<BombMoment>> {
        self.told(name, count, |value| {
            use BombMoment::*;
            let all = [
                PickedUp,
                Dropped,
                PlantStarted,
                Planted,
                DefuseStarted,
                DefuseStopped,
                Defused,
                Exploded,
            ];
            all.get(usize::from(value)).copied()
        })
    }

    fn somebody(&self, name: &str, count: usize) -> Result<Vec<PlayerId>> {
        Ok(self
            .number(name, count)?
            .into_iter()
            .map(PlayerId)
            .collect())
    }

    /// Zero is nobody.
    fn player(&self, name: &str, count: usize) -> Result<Vec<Option<PlayerId>>> {
        let all = self.somebody(name, count)?.into_iter();
        Ok(all
            .map(|player| (player.0 != 0).then_some(player))
            .collect())
    }

    fn place(&self, name: &str, count: usize) -> Result<Vec<Option<[f32; 3]>>> {
        let known = self.flag(&format!("{name}.known"), count)?.into_iter();
        let places = self.vector(name, count)?.into_iter();
        Ok(known
            .zip(places)
            .map(|(known, place)| known.then_some(place))
            .collect())
    }

    fn cloud(&self, name: &str, count: usize) -> Result<Vec<Option<Cloud>>> {
        let all = self
            .text(name, count)?
            .into_iter()
            .map(|text| match text.as_str() {
                "" => Ok(None),
                text => Cloud::from_text(text)
                    .map(Some)
                    .context("a cloud is damaged"),
            });
        all.collect()
    }

    fn paint(&self, name: &str, count: usize) -> Result<Vec<Option<Paint>>> {
        let kit = self.some(&format!("{name}.kit"), count)?.into_iter();
        let seed = self.some(&format!("{name}.seed"), count)?.into_iter();
        let wear = self.some(&format!("{name}.wear"), count)?.into_iter();
        let all = kit.zip(seed.zip(wear));
        Ok(all
            .map(|(kit, (seed, wear))| {
                Some(Paint {
                    kit: kit?,
                    seed: seed?,
                    wear: wear?,
                })
            })
            .collect())
    }

    fn charm(&self, name: &str, count: usize) -> Result<Vec<Option<Charm>>> {
        let kit = self.some(&format!("{name}.kit"), count)?.into_iter();
        let seed = self.some(&format!("{name}.seed"), count)?.into_iter();
        let sticker = self.some(&format!("{name}.sticker"), count)?.into_iter();
        let offset = self.vector(&format!("{name}.offset"), count)?.into_iter();
        let all = kit.zip(seed).zip(sticker.zip(offset));
        Ok(all
            .map(|((kit, seed), (sticker, offset))| {
                Some(Charm {
                    kit: kit?,
                    seed: seed?,
                    sticker,
                    offset,
                })
            })
            .collect())
    }

    /// The tracks of so many owners. `read` is for the values in all of them.
    fn track<T>(
        &self,
        name: &str,
        owners: usize,
        read: impl FnOnce(&Self, &str, usize) -> Result<Vec<T>>,
    ) -> Result<Vec<Track<T>>> {
        let ticks = format!("{name}.tick");
        let changes = self.count(&ticks)?;
        let values = read(self, &format!("{name}.value"), changes)?;
        let all = self
            .number(&ticks, changes)?
            .into_iter()
            .zip(values)
            .collect();
        let tracks = cut(all, self.number(&format!("{name}.changes"), owners)?)?;
        Ok(tracks.into_iter().map(Track).collect())
    }

    fn numbers<T: Number>(&self, name: &str, owners: usize) -> Result<Vec<Track<T>>> {
        self.track(name, owners, Self::number)
    }

    fn flags(&self, name: &str, owners: usize) -> Result<Vec<Track<bool>>> {
        self.track(name, owners, Self::flag)
    }

    fn texts(&self, name: &str, owners: usize) -> Result<Vec<Track<String>>> {
        self.track(name, owners, Self::text)
    }

    fn players(&self, name: &str, owners: usize) -> Result<Vec<Track<Option<PlayerId>>>> {
        self.track(name, owners, Self::player)
    }

    fn vectors<const N: usize>(&self, name: &str, owners: usize) -> Result<Vec<Track<[f32; N]>>> {
        self.track(name, owners, Self::vector)
    }

    /// Which item, one higher so that zero is none.
    fn held(&self, name: &str, owners: usize) -> Result<Vec<Track<Option<usize>>>> {
        self.track(name, owners, |all, name, count| {
            Ok(all
                .size(name, count)?
                .into_iter()
                .map(|item| item.checked_sub(1))
                .collect())
        })
    }

    fn carried(&self, name: &str, owners: usize) -> Result<Vec<Track<Vec<usize>>>> {
        self.track(name, owners, |all, name, count| {
            let items = all.size(name, all.count(name)?)?;
            cut(items, all.number(&format!("{name}.count"), count)?)
        })
    }
}
