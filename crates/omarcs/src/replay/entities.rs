//! Rebuilds the life of every entity from the parser's log of changes.

use std::collections::BTreeMap;

use ahash::AHashMap;
use csgoproto::maps::WEAPINDICIES;
use parser::second_pass::replay::{CREATED, DELETED, LENGTH, ReplayLog, field_name};
use parser::second_pass::variants::Variant;

use super::{Charm, Paint, Sticker, Track};
use crate::match_facts::PlayerId;

/// The handle that refers to no entity.
pub const NOTHING: u32 = 0xFF_FFFF;

const VOXELS: &str = "m_VoxelFrameData";
const ATTRIBUTE: &str = "CEconItemAttribute.m_iAttributeDefinitionIndex";
const ATTRIBUTE_VALUE: &str = "CEconItemAttribute.m_iRawValue32";
/// Fields that hold a list. Every other field has one value.
const LISTS: &[&str] = &[
    "CCSPlayer_WeaponServices.m_hMyWeapons",
    "CCSPlayer_WeaponServices.m_iAmmo",
    "m_pReserveAmmo",
    "m_firePositions",
    "m_bFireIsBurning",
    "m_BurnNormal",
    "m_vecPlayerPatchEconIndices",
    ATTRIBUTE,
    ATTRIBUTE_VALUE,
];

type Changes = Vec<(i32, Variant)>;

#[derive(Debug, Default)]
pub struct Life {
    pub class: String,
    pub entity: i32,
    pub from: i32,
    /// The tick it was removed, or the last one of the demo.
    pub to: i32,
    /// Whether it was removed before the demo ended.
    pub ended: bool,
    pub voxels: Option<Vec<u8>>,
    serial: u32,
    created: i32,
    values: AHashMap<(&'static str, u16), Changes>,
}

#[derive(Debug, Default)]
pub struct Entities {
    pub lives: Vec<Life>,
    slots: AHashMap<i32, Vec<usize>>,
    players: AHashMap<usize, PlayerId>,
}

impl Entities {
    pub fn new(log: ReplayLog) -> Self {
        let mut entities = Self::default();
        let mut open = AHashMap::<i32, usize>::new();
        let mut voxel_sizes = AHashMap::<usize, usize>::new();
        // The ticks at which the demo lists every living entity again.
        let mut listings = Vec::new();
        let last_tick = log.changes.last().map_or(0, |change| change.tick);
        for change in log.changes {
            let slot = change.entity;
            if change.field == CREATED {
                let Variant::U64(value) = change.value else {
                    continue;
                };
                let (serial, class) = ((value >> 32) as u32, &log.classes[value as u32 as usize]);
                if class == "CCSGameRulesProxy" {
                    listings.push(change.tick);
                }
                if let Some(&index) = open.get(&slot) {
                    let life = &mut entities.lives[index];
                    if life.serial == serial && life.class == *class {
                        life.created = change.tick;
                        continue;
                    }
                    (life.to, life.ended) = (change.tick, true);
                }
                let index = entities.lives.len();
                entities.lives.push(Life {
                    class: class.clone(),
                    entity: slot,
                    from: change.tick,
                    created: change.tick,
                    to: i32::MAX,
                    serial,
                    ..Life::default()
                });
                entities.slots.entry(slot).or_default().push(index);
                open.insert(slot, index);
                continue;
            }
            let Some(&index) = open.get(&slot) else {
                continue;
            };
            let life = &mut entities.lives[index];
            if change.field == DELETED {
                (life.to, life.ended) = (change.tick, true);
                open.remove(&slot);
                continue;
            }
            let name = field_name(change.field);
            if name == VOXELS {
                if change.index != LENGTH {
                    let bytes = life.voxels.get_or_insert_default();
                    let at = usize::from(change.index);
                    if bytes.len() <= at {
                        bytes.resize(at + 1, 0);
                    }
                    bytes[at] = as_u32(&change.value).unwrap_or(0) as u8;
                }
                continue;
            }
            if name == "m_nVoxelFrameDataSize" {
                voxel_sizes.insert(index, as_u32(&change.value).unwrap_or(0) as usize);
            }
            let position = match name {
                _ if change.index == LENGTH => LENGTH,
                ATTRIBUTE | ATTRIBUTE_VALUE => change.outer,
                _ if LISTS.contains(&name) => change.index,
                _ => 0,
            };
            let changes = life.values.entry((name, position)).or_default();
            match changes.last_mut() {
                // Within a tick only the value it ends with was ever real.
                Some((tick, value)) if *tick == change.tick => *value = change.value,
                _ => changes.push((change.tick, change.value)),
            }
        }
        for (index, life) in entities.lives.iter_mut().enumerate() {
            if life.to == i32::MAX {
                // Removed at the very tick of a listing, which then leaves it out.
                let missed = listings.partition_point(|tick| *tick <= life.created);
                life.ended = missed < listings.len();
                life.to = listings.get(missed).copied().unwrap_or(last_tick);
            }
            if let Some(bytes) = &mut life.voxels {
                bytes.truncate(voxel_sizes.get(&index).copied().unwrap_or(0));
            }
            for changes in life.values.values_mut() {
                changes.dedup_by(|next, kept| next.1 == kept.1);
            }
        }
        for index in 0..entities.lives.len() {
            if entities.lives[index].class == "CCSPlayerPawn"
                && let Some(player) = entities.find_player(index)
            {
                entities.players.insert(index, player);
            }
        }
        entities
    }

    fn find_player(&self, pawn: usize) -> Option<PlayerId> {
        self.lives[pawn]
            .changes("m_hController")
            .iter()
            .rev()
            .find_map(|(tick, handle)| {
                let controller = &self.lives[self.resolve(as_u32(handle)?, *tick)?];
                let id = controller.last("m_steamID").and_then(as_u64)?;
                (id != 0).then_some(PlayerId(id))
            })
    }

    pub fn pawn_player(&self, pawn: usize) -> Option<PlayerId> {
        self.players.get(&pawn).copied()
    }

    /// The entity a handle refers to around a tick.
    pub fn resolve(&self, handle: u32, tick: i32) -> Option<usize> {
        if handle & NOTHING == NOTHING {
            return None;
        }
        let serial = handle >> 14 & 0x3FF;
        let lives = self.slots.get(&((handle & 0x3FFF) as i32))?;
        let same = |index: &&usize| self.lives[**index].serial & 0x3FF == serial;
        lives
            .iter()
            .rev()
            .filter(same)
            .find(|index| self.lives[**index].from <= tick)
            .or_else(|| lives.iter().find(same))
            .copied()
    }

    /// The player whose body is in a slot at a tick.
    pub fn player_in(&self, slot: i32, tick: i32) -> Option<PlayerId> {
        let lives = self.slots.get(&slot)?;
        let life = lives
            .iter()
            .rev()
            .find(|index| self.lives[**index].from <= tick)?;
        self.pawn_player(*life)
    }

    pub fn player(&self, handle: u32, tick: i32) -> Option<PlayerId> {
        self.pawn_player(self.resolve(handle, tick)?)
    }
}

impl Life {
    pub fn element(&self, name: &'static str, index: u16) -> &[(i32, Variant)] {
        self.values.get(&(name, index)).map_or(&[], Vec::as_slice)
    }

    pub fn changes(&self, name: &'static str) -> &[(i32, Variant)] {
        self.element(name, 0)
    }

    pub fn last(&self, name: &'static str) -> Option<&Variant> {
        self.changes(name).last().map(|(_, value)| value)
    }

    fn element_at(&self, name: &'static str, index: u16, tick: i32) -> Option<&Variant> {
        let changes = self.element(name, index);
        let next = changes.partition_point(|(changed, _)| *changed <= tick);
        changes[..next].last().map(|(_, value)| value)
    }

    pub fn at(&self, name: &'static str, tick: i32) -> Option<&Variant> {
        self.element_at(name, 0, tick)
    }

    fn track<T: Clone + PartialEq>(
        &self,
        name: &'static str,
        read: fn(&Variant) -> Option<T>,
    ) -> Track<T> {
        let mut track = Track::default();
        for (tick, value) in self.changes(name) {
            if let Some(value) = read(value) {
                track.push(*tick, value);
            }
        }
        track
    }

    pub fn signed(&self, name: &'static str) -> Track<i32> {
        self.track(name, as_i32)
    }

    pub fn unsigned(&self, name: &'static str) -> Track<u32> {
        self.track(name, as_u32)
    }

    pub fn float(&self, name: &'static str) -> Track<f32> {
        self.track(name, as_f32)
    }

    pub fn flag(&self, name: &'static str) -> Track<bool> {
        self.track(name, as_bool)
    }

    /// A list after each tick that changed any of it.
    pub fn list(&self, name: &'static str) -> Vec<(i32, Vec<&Variant>)> {
        let mut parts = self
            .values
            .iter()
            .filter(|((field, _), _)| *field == name)
            .map(|((_, index), changes)| (*index, changes))
            .collect::<Vec<_>>();
        parts.sort_by_key(|(index, _)| *index);
        let mut ticks = parts
            .iter()
            .flat_map(|(_, changes)| changes.iter().map(|(tick, _)| *tick))
            .collect::<Vec<_>>();
        ticks.sort_unstable();
        ticks.dedup();
        ticks
            .into_iter()
            .map(|tick| {
                let length = self
                    .element_at(name, LENGTH, tick)
                    .and_then(as_u32)
                    .map_or(LENGTH, |n| n as u16);
                let values = parts
                    .iter()
                    .filter(|(index, _)| *index < length)
                    .filter_map(|(index, _)| self.element_at(name, *index, tick))
                    .collect();
                (tick, values)
            })
            .collect()
    }

    /// Every position it was at. Entities send the block they are in and where
    /// inside it, each only when it changes.
    pub fn positions(&self) -> Vec<(i32, [f32; 3])> {
        const NAMES: [[[&str; 2]; 3]; 2] = [
            [
                [
                    "CBodyComponentBaseAnimGraph.m_cellX",
                    "CBodyComponentBaseAnimGraph.m_vecX",
                ],
                [
                    "CBodyComponentBaseAnimGraph.m_cellY",
                    "CBodyComponentBaseAnimGraph.m_vecY",
                ],
                [
                    "CBodyComponentBaseAnimGraph.m_cellZ",
                    "CBodyComponentBaseAnimGraph.m_vecZ",
                ],
            ],
            [
                [
                    "CBodyComponentBaseModelEntity.m_cellX",
                    "CBodyComponentBaseModelEntity.m_vecX",
                ],
                [
                    "CBodyComponentBaseModelEntity.m_cellY",
                    "CBodyComponentBaseModelEntity.m_vecY",
                ],
                [
                    "CBodyComponentBaseModelEntity.m_cellZ",
                    "CBodyComponentBaseModelEntity.m_vecZ",
                ],
            ],
        ];
        let Some(names) = NAMES
            .iter()
            .find(|names| !self.changes(names[0][0]).is_empty())
        else {
            return Vec::new();
        };
        let mut ticks = names
            .iter()
            .flatten()
            .flat_map(|name| self.changes(name).iter().map(|(tick, _)| *tick))
            .collect::<Vec<_>>();
        ticks.sort_unstable();
        ticks.dedup();
        ticks
            .into_iter()
            .filter_map(|tick| {
                let mut point = [0.0; 3];
                for (value, [cell, inside]) in point.iter_mut().zip(names) {
                    let cell = self.at(cell, tick).and_then(as_u32)?;
                    *value =
                        cell as f32 * 512.0 - 16384.0 + self.at(inside, tick).and_then(as_f32)?;
                }
                Some((tick, point))
            })
            .collect()
    }

    /// Item attributes by number, with the bits of their value.
    pub fn attributes(&self, tick: i32) -> BTreeMap<u32, u32> {
        let length = self
            .element_at(ATTRIBUTE, LENGTH, tick)
            .and_then(as_u32)
            .unwrap_or(0);
        (0..length.min(64) as u16)
            .filter_map(|index| {
                let number = self.element_at(ATTRIBUTE, index, tick).and_then(as_u32)?;
                let value = self
                    .element_at(ATTRIBUTE_VALUE, index, tick)
                    .and_then(as_f32)?;
                Some((number, value.to_bits()))
            })
            .collect()
    }
}

/// Attributes 6 to 8 hold the finish, its pattern and its wear.
pub fn paint(attributes: &BTreeMap<u32, u32>) -> Option<Paint> {
    let value = |number: u32| attributes.get(&number).map(|bits| f32::from_bits(*bits));
    let kit = value(6)? as u32;
    (kit != 0).then(|| Paint {
        kit,
        seed: value(7).unwrap_or(0.0) as u32,
        wear: value(8).unwrap_or(0.0),
    })
}

/// Stickers have four attributes a slot from 113, their offset from 278 and
/// their place from 290.
pub fn stickers(attributes: &BTreeMap<u32, u32>) -> Vec<Sticker> {
    let value = |number: u32| {
        attributes
            .get(&number)
            .map_or(0.0, |bits| f32::from_bits(*bits))
    };
    (0..6)
        .filter_map(|slot| {
            let kit = *attributes.get(&(113 + slot * 4))?;
            (kit != 0).then(|| Sticker {
                slot,
                place: attributes.get(&(290 + slot)).copied().unwrap_or(slot),
                kit,
                wear: value(114 + slot * 4),
                offset: [value(278 + slot * 2), value(279 + slot * 2)],
                rotation: value(116 + slot * 4),
            })
        })
        .collect()
}

/// Attributes from 299 hold a charm, its offset and its pattern; 321 a sticker.
pub fn charm(attributes: &BTreeMap<u32, u32>) -> Option<Charm> {
    let kit = *attributes.get(&299)?;
    let offset = |number: u32| {
        attributes
            .get(&number)
            .map_or(0.0, |bits| f32::from_bits(*bits))
    };
    (kit != 0).then(|| Charm {
        kit,
        seed: attributes.get(&306).copied().unwrap_or(0),
        sticker: attributes.get(&321).copied().filter(|kit| *kit != 0),
        offset: [300, 301, 302].map(offset),
    })
}

pub fn definition_name(definition: u32) -> &'static str {
    WEAPINDICIES.get(&definition).copied().unwrap_or("")
}

pub fn as_bool(value: &Variant) -> Option<bool> {
    match value {
        Variant::Bool(value) => Some(*value),
        _ => None,
    }
}

pub fn as_u32(value: &Variant) -> Option<u32> {
    match value {
        Variant::U32(value) => Some(*value),
        Variant::I32(value) => u32::try_from(*value).ok(),
        _ => None,
    }
}

pub fn as_i32(value: &Variant) -> Option<i32> {
    match value {
        Variant::I32(value) => Some(*value),
        Variant::U32(value) => i32::try_from(*value).ok(),
        _ => None,
    }
}

pub fn as_u64(value: &Variant) -> Option<u64> {
    match value {
        Variant::U64(value) => Some(*value),
        Variant::String(value) => value.parse().ok(),
        _ => None,
    }
}

pub fn as_f32(value: &Variant) -> Option<f32> {
    match value {
        Variant::F32(value) => Some(*value),
        _ => None,
    }
}

pub fn as_vector(value: &Variant) -> Option<[f32; 3]> {
    match value {
        Variant::VecXYZ(value) => Some(*value),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use parser::second_pass::replay::{ReplayChange, field_number};

    #[derive(Default)]
    struct Demo(ReplayLog);

    impl Demo {
        fn change(&mut self, tick: i32, entity: i32, field: u8, at: (u16, u16), value: Variant) {
            let (outer, index) = at;
            self.0.changes.push(ReplayChange {
                tick,
                entity,
                field,
                index,
                outer,
                value,
            });
        }

        fn create(&mut self, tick: i32, entity: i32, serial: u64, class: &str) {
            let class = u64::from(self.0.class(class));
            self.change(
                tick,
                entity,
                CREATED,
                (0, 0),
                Variant::U64(serial << 32 | class),
            );
        }

        fn set(&mut self, tick: i32, entity: i32, name: &str, value: Variant) {
            self.change(tick, entity, field_number(name), (0, 3), value);
        }
    }

    #[test]
    fn an_entity_listed_again_is_still_the_same() {
        let mut demo = Demo::default();
        demo.create(1, 5, 9, "CCSGameRulesProxy");
        demo.create(1, 7, 1, "CAK47");
        demo.set(1, 7, "CAK47.m_iClip1", Variant::U32(30));
        demo.create(1, 8, 2, "CAK47");
        // The next part starts from default values, then sends the real ones.
        demo.create(50, 5, 9, "CCSGameRulesProxy");
        demo.create(50, 7, 1, "CAK47");
        demo.set(50, 7, "CAK47.m_iClip1", Variant::U32(0));
        demo.set(50, 7, "CAK47.m_iClip1", Variant::U32(30));
        demo.set(60, 7, "CAK47.m_iClip1", Variant::U32(29));
        let entities = Entities::new(demo.0);
        assert_eq!(entities.lives.len(), 3);
        let gun = &entities.lives[1];
        assert_eq!(gun.unsigned("m_iClip1").0, vec![(1, 30), (60, 29)]);
        assert_eq!((gun.from, gun.to, gun.ended), (1, 60, false));
        let gone = &entities.lives[2];
        assert_eq!(
            (gone.to, gone.ended),
            (50, true),
            "left out of the second listing"
        );
    }

    #[test]
    fn a_handle_picks_the_entity_with_its_serial() {
        let mut demo = Demo::default();
        demo.create(1, 7, 1, "CAK47");
        demo.create(90, 7, 2, "CDEagle");
        let entities = Entities::new(demo.0);
        assert_eq!(entities.resolve(1 << 14 | 7, 95), Some(0));
        assert_eq!(entities.resolve(2 << 14 | 7, 95), Some(1));
        assert_eq!(entities.resolve(NOTHING, 95), None);
    }

    #[test]
    fn a_shorter_list_drops_what_it_had() {
        let mut demo = Demo::default();
        let number = field_number("CAK47.CEconItemAttribute.m_iAttributeDefinitionIndex");
        let value = field_number("CAK47.CEconItemAttribute.m_iRawValue32");
        demo.create(1, 7, 1, "CAK47");
        demo.change(1, 7, number, (0, LENGTH), Variant::U32(2));
        for (index, (name, bits)) in [(6, 675.0), (80, 4.0)].into_iter().enumerate() {
            demo.change(1, 7, number, (index as u16, 0), Variant::U32(name));
            demo.change(1, 7, value, (index as u16, 1), Variant::F32(bits));
        }
        demo.change(5, 7, number, (0, LENGTH), Variant::U32(1));
        let entities = Entities::new(demo.0);
        let gun = &entities.lives[0];
        assert_eq!(gun.attributes(1).len(), 2);
        assert_eq!(paint(&gun.attributes(5)).unwrap().kit, 675);
        assert!(!gun.attributes(5).contains_key(&80));
    }
}
