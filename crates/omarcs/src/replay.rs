//! Everything besides the players' movement that a replay shows: grenades and
//! what they leave behind, the bomb, guns and their skins, money and armour.

mod entities;
mod json;
pub mod smoke;

use std::collections::BTreeMap;

use parser::second_pass::game_events::GameEvent;
use parser::second_pass::replay::{ReplayLog, SoundStart};
use serde::{Deserialize, Serialize, Serializer};

use crate::match_facts::PlayerId;
pub(crate) use entities::definition_name;
use entities::{Entities, Life};

/// A value and the ticks at which it became something else.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Track<T>(pub Vec<(i32, T)>);

impl<T> Default for Track<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T: Clone + PartialEq> Track<T> {
    fn push(&mut self, tick: i32, value: T) {
        if self.0.last().is_none_or(|(_, last)| *last != value) {
            self.0.push((tick, value));
        }
    }

    pub fn at(&self, tick: i32) -> Option<&T> {
        let next = self.0.partition_point(|(changed, _)| *changed <= tick);
        self.0[..next].last().map(|(_, value)| value)
    }

    /// The value on entering a range of ticks, then its changes inside it.
    pub fn between(&self, from: i32, to: i32) -> Self {
        let start = self.0.partition_point(|(tick, _)| *tick <= from);
        let end = self.0.partition_point(|(tick, _)| *tick <= to);
        let entering = start
            .checked_sub(1)
            .map(|last| (from, self.0[last].1.clone()));
        Self(
            entering
                .into_iter()
                .chain(self.0[start..end.max(start)].iter().cloned())
                .collect(),
        )
    }
}

/// Written as text, since a SteamID does not fit a JavaScript number.
fn text_id<S: Serializer>(id: &Option<PlayerId>, serializer: S) -> Result<S::Ok, S::Error> {
    id.map(|id| id.0.to_string()).serialize(serializer)
}

fn tenths(value: f32) -> f32 {
    (value * 10.0).round() / 10.0
}

pub(crate) fn rounded(point: [f32; 3]) -> [f32; 3] {
    point.map(tenths)
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paint {
    pub kit: u32,
    pub seed: u32,
    pub wear: f32,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sticker {
    pub slot: u32,
    /// Which of the model's places for stickers its offset counts from.
    pub place: u32,
    pub kit: u32,
    pub wear: f32,
    pub offset: [f32; 2],
    pub rotation: f32,
}

/// A little figure hanging from a gun.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Charm {
    pub kit: u32,
    pub seed: u32,
    /// The sticker in it, for the one that holds stickers.
    pub sticker: Option<u32>,
    pub offset: [f32; 3],
}

/// How a player looks and plays, as the demo last knew it.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    /// Identifies the model file, by the game's own hash of its name.
    pub model: BTreeMap<&'static str, String>,
    pub gloves: Option<u32>,
    pub glove_paint: Option<Paint>,
    pub crosshair: String,
    pub left_handed: bool,
    pub viewmodel: [f32; 4],
    pub color: i32,
}

#[derive(Clone, Debug, Default)]
pub struct PlayerTracks {
    pub armor: Track<i32>,
    pub helmet: Track<bool>,
    pub kit: Track<bool>,
    pub money: Track<i32>,
    pub spent: Track<i32>,
    pub equipment: Track<u32>,
    /// Seconds of blindness, at the tick each flash landed.
    pub flashes: Track<f32>,
    pub scoped: Track<bool>,
    pub zoom: Track<u32>,
    pub walking: Track<bool>,
    pub airborne: Track<bool>,
    pub place: Track<String>,
    /// Indexes into [`Replay::items`].
    pub carried: Track<Vec<usize>>,
    pub held: Track<Option<usize>>,
    /// Aim punch: angle, its speed and the server tick both belong to.
    pub punch: Track<[f32; 6]>,
    /// What pushed their body as they died, as mass times speed.
    pub push: Track<[f32; 3]>,
}

#[derive(Clone, Debug, Default)]
pub struct Item {
    pub definition: u32,
    pub name: &'static str,
    pub paint: Option<Paint>,
    /// Kills on its counter, when it has one.
    pub stat_trak: Option<u32>,
    pub stickers: Vec<Sticker>,
    pub charm: Option<Charm>,
    pub name_tag: String,
    pub first_owner: Option<PlayerId>,
    pub holder: Track<Option<PlayerId>>,
    pub clip: Track<u32>,
    pub reserve: Track<i32>,
    pub reloading: Track<bool>,
    pub silenced: Track<bool>,
    /// Where it lies while nobody carries it: position and rotation.
    pub lying: Track<[f32; 6]>,
    pub from: i32,
    pub to: i32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GrenadeKind {
    Smoke,
    Flash,
    He,
    Molotov,
    Incendiary,
    Decoy,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Grenade {
    pub kind: GrenadeKind,
    #[serde(serialize_with = "text_id")]
    pub thrower: Option<PlayerId>,
    pub thrown: i32,
    /// Where and how fast it left the hand.
    pub origin: [f32; 3],
    pub velocity: [f32; 3],
    /// Tick and position, for as long as it moves.
    pub path: Vec<(i32, f32, f32, f32)>,
    pub bounces: Vec<i32>,
    /// When it went off. A grenade still in the air at the end of the round never does.
    pub popped: Option<i32>,
    pub position: [f32; 3],
    pub ended: i32,
    /// The 20 unit cells a smoke fills, see [`smoke::Cloud`].
    pub cloud: Option<smoke::Cloud>,
    #[serde(skip)]
    pub(crate) entity: i32,
}

#[derive(Clone, Debug, Serialize)]
pub struct Flame {
    pub at: [f32; 3],
    pub from: i32,
    pub to: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fire {
    #[serde(serialize_with = "text_id")]
    pub thrower: Option<PlayerId>,
    pub from: i32,
    pub to: i32,
    pub flames: Vec<Flame>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BombMoment {
    PickedUp,
    Dropped,
    PlantStarted,
    Planted,
    DefuseStarted,
    DefuseStopped,
    Defused,
    Exploded,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BombEvent {
    pub tick: i32,
    pub moment: BombMoment,
    #[serde(serialize_with = "text_id")]
    pub player: Option<PlayerId>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlantedBomb {
    pub from: i32,
    pub to: i32,
    pub site: char,
    pub at: [f32; 3],
    pub angles: [f32; 3],
    pub seconds: f32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Purchase {
    pub tick: i32,
    #[serde(serialize_with = "text_id")]
    pub player: Option<PlayerId>,
    pub item: String,
    pub cost: i32,
    pub refunded: bool,
}

/// A sound the server had everyone play: steps, bounces, hits, explosions. Shots and
/// reloads are not among them, since games work those out for themselves.
#[derive(Clone, Debug)]
pub struct Sound {
    pub tick: i32,
    /// The game's hash of its name.
    pub name: u32,
    pub player: Option<PlayerId>,
    pub at: Option<[f32; 3]>,
}

#[derive(Debug, Default)]
pub struct Replay {
    pub looks: BTreeMap<PlayerId, Look>,
    pub players: BTreeMap<PlayerId, PlayerTracks>,
    pub items: Vec<Item>,
    pub grenades: Vec<Grenade>,
    pub fires: Vec<Fire>,
    pub bombs: Vec<PlantedBomb>,
    pub bomb_events: Vec<BombEvent>,
    pub purchases: Vec<Purchase>,
    pub sounds: Vec<Sound>,
}

impl Replay {
    pub fn new(mut log: ReplayLog, events: &[GameEvent]) -> Self {
        let sounds = std::mem::take(&mut log.sounds);
        let entities = Entities::new(log);
        let mut replay = Self::default();
        let mut item_of = BTreeMap::new();
        for (index, life) in entities.lives.iter().enumerate() {
            match life.class.as_str() {
                "CCSPlayerPawn" | "CCSPlayerController" | "CCSGameRulesProxy" => {}
                "CInferno" => replay.fires.extend(fire(life, &entities)),
                "CPlantedC4" => replay.bombs.extend(planted_bomb(life)),
                class if class.ends_with("Projectile") => {
                    replay.grenades.extend(grenade(life, &entities));
                }
                _ => {
                    item_of.insert(index, replay.items.len());
                    replay.items.push(item(life, &entities));
                }
            }
        }
        for (index, life) in entities.lives.iter().enumerate() {
            if life.class == "CCSPlayerPawn" {
                replay.pawn(index, life, &entities, &item_of);
            }
        }
        for life in &entities.lives {
            if life.class == "CCSPlayerController" {
                replay.controller(life);
            }
        }
        replay.grenades.sort_by_key(|grenade| grenade.thrown);
        replay.fires.sort_by_key(|fire| fire.from);
        for event in events {
            replay.event(event);
        }
        replay.sounds = sounds
            .into_iter()
            .map(
                |SoundStart {
                     tick,
                     name,
                     entity,
                     at,
                 }| Sound {
                    tick,
                    name,
                    player: entities.player_in(entity, tick),
                    at: at.map(rounded),
                },
            )
            .collect();
        replay
    }

    fn pawn(
        &mut self,
        index: usize,
        life: &Life,
        entities: &Entities,
        item_of: &BTreeMap<usize, usize>,
    ) {
        let Some(player) = entities.pawn_player(index) else {
            return;
        };
        let look = self.looks.entry(player).or_default();
        let sides = life.unsigned("m_iTeamNum");
        for (tick, model) in life.changes("CBodyComponentBaseAnimGraph.m_hModel") {
            if let (Some(side), Some(model)) =
                (sides.at(*tick).and_then(side_name), entities::as_u64(model))
            {
                look.model.insert(side, model.to_string());
            }
        }
        let last = |name: &'static str| life.last(name);
        look.gloves = last("m_iItemDefinitionIndex")
            .and_then(entities::as_u32)
            .filter(|glove| *glove != 0);
        look.glove_paint = entities::paint(&life.attributes(life.to));
        look.left_handed = last("m_bLeftHanded")
            .and_then(entities::as_bool)
            .unwrap_or(false);
        look.viewmodel = [
            "m_flViewmodelFOV",
            "m_flViewmodelOffsetX",
            "m_flViewmodelOffsetY",
            "m_flViewmodelOffsetZ",
        ]
        .map(|name| last(name).and_then(entities::as_f32).unwrap_or(0.0));

        let item_at = |handle: u32, tick: i32| {
            entities
                .resolve(handle, tick)
                .and_then(|life| item_of.get(&life).copied())
        };
        let tracks = self.players.entry(player).or_default();
        tracks.armor.0.extend(life.signed("m_ArmorValue").0);
        tracks
            .helmet
            .0
            .extend(life.flag("CCSPlayer_ItemServices.m_bHasHelmet").0);
        tracks
            .kit
            .0
            .extend(life.flag("CCSPlayer_ItemServices.m_bHasDefuser").0);
        tracks
            .equipment
            .0
            .extend(life.unsigned("m_unCurrentEquipmentValue").0);
        tracks.scoped.0.extend(life.flag("m_bIsScoped").0);
        tracks
            .zoom
            .0
            .extend(life.unsigned("CCSPlayer_CameraServices.m_iFOV").0);
        tracks.walking.0.extend(life.flag("m_bIsWalking").0);
        for (tick, handle) in life.unsigned("m_hGroundEntity").0 {
            tracks.airborne.push(tick, handle == entities::NOTHING);
        }
        for (tick, place) in life.changes("m_szLastPlaceName") {
            if let parser::second_pass::variants::Variant::String(place) = place {
                tracks.place.push(*tick, place.clone());
            }
        }
        // The game keeps the length of the last flash, so only a rise or a new length is a flash.
        for (tick, seconds) in life.float("m_flFlashDuration").0 {
            tracks.flashes.0.push((tick, seconds));
        }
        for (tick, handle) in life.unsigned("CCSPlayer_WeaponServices.m_hActiveWeapon").0 {
            tracks.held.push(tick, item_at(handle, tick));
        }
        for (tick, handles) in life.list("CCSPlayer_WeaponServices.m_hMyWeapons") {
            let items = handles
                .iter()
                .filter_map(|handle| item_at(entities::as_u32(handle)?, tick))
                .collect();
            tracks.carried.push(tick, items);
        }
        for (tick, push) in life.changes("m_vRagdollDamageForce") {
            if let Some(push) = entities::as_vector(push) {
                tracks.push.push(*tick, push.map(f32::round));
            }
        }
        for (tick, angle) in life.changes("CCSPlayer_AimPunchServices.m_predictableBaseAngle") {
            let Some(angle) = entities::as_vector(angle) else {
                continue;
            };
            let speed = life
                .at(
                    "CCSPlayer_AimPunchServices.m_predictableBaseAngleVel",
                    *tick,
                )
                .and_then(entities::as_vector)
                .unwrap_or_default();
            tracks.punch.push(
                *tick,
                [angle[0], angle[1], angle[2], speed[0], speed[1], speed[2]],
            );
        }
    }

    fn controller(&mut self, life: &Life) {
        let Some(player) = life
            .last("m_steamID")
            .and_then(entities::as_u64)
            .filter(|id| *id != 0)
        else {
            return;
        };
        let player = PlayerId(player);
        let look = self.looks.entry(player).or_default();
        if let Some(parser::second_pass::variants::Variant::String(code)) =
            life.last("m_szCrosshairCodes")
        {
            look.crosshair = code.clone();
        }
        look.color = life
            .last("m_iCompTeammateColor")
            .and_then(entities::as_i32)
            .unwrap_or(-1);
        let tracks = self.players.entry(player).or_default();
        tracks.money.0.extend(
            life.signed("CCSPlayerController_InGameMoneyServices.m_iAccount")
                .0,
        );
        tracks.spent.0.extend(
            life.signed("CCSPlayerController_InGameMoneyServices.m_iCashSpentThisRound")
                .0,
        );
    }

    fn event(&mut self, event: &GameEvent) {
        let field = |name: &str| {
            event
                .fields
                .iter()
                .find(|field| field.name == name)
                .and_then(|field| field.data.as_ref())
        };
        let player = |name: &str| {
            field(name)
                .and_then(entities::as_u64)
                .filter(|id| *id != 0)
                .map(PlayerId)
        };
        let moment = match event.name.as_str() {
            "bomb_pickup" => BombMoment::PickedUp,
            "bomb_dropped" => BombMoment::Dropped,
            "bomb_beginplant" => BombMoment::PlantStarted,
            "bomb_planted" => BombMoment::Planted,
            "bomb_begindefuse" => BombMoment::DefuseStarted,
            "bomb_abortdefuse" => BombMoment::DefuseStopped,
            "bomb_defused" => BombMoment::Defused,
            "bomb_exploded" => BombMoment::Exploded,
            "flashbang_detonate"
            | "hegrenade_detonate"
            | "smokegrenade_detonate"
            | "decoy_started" => {
                let entity = field("entityid").and_then(entities::as_i32);
                let at = ["x", "y", "z"]
                    .map(|axis| field(axis).and_then(entities::as_f32).unwrap_or(0.0));
                let found = self.grenades.iter_mut().rev().find(|grenade| {
                    Some(grenade.entity) == entity
                        && grenade.thrown <= event.tick
                        && event.tick <= grenade.ended + 2
                });
                if let Some(grenade) = found {
                    grenade.popped = Some(event.tick);
                    grenade.position = rounded(at);
                }
                return;
            }
            "item_purchase" => {
                self.purchases.push(Purchase {
                    tick: event.tick,
                    player: player("steamid"),
                    item: match field("item_name") {
                        Some(parser::second_pass::variants::Variant::String(name)) => name.clone(),
                        _ => String::new(),
                    },
                    cost: field("cost").and_then(entities::as_i32).unwrap_or(0),
                    refunded: field("was_sold")
                        .and_then(entities::as_bool)
                        .unwrap_or(false),
                });
                return;
            }
            _ => return,
        };
        self.bomb_events.push(BombEvent {
            tick: event.tick,
            moment,
            player: player("user_steamid"),
        });
    }
}

fn side_name(team: &u32) -> Option<&'static str> {
    match team {
        2 => Some("T"),
        3 => Some("CT"),
        _ => None,
    }
}

fn item(life: &Life, entities: &Entities) -> Item {
    let definition = life
        .last("m_iItemDefinitionIndex")
        .and_then(entities::as_u32)
        .unwrap_or(0);
    let attributes = life.attributes(life.to);
    let owner = |name: &'static str| life.last(name).and_then(entities::as_u32).unwrap_or(0);
    let first_owner = u64::from(owner("m_OriginalOwnerXuidHigh")) << 32
        | u64::from(owner("m_OriginalOwnerXuidLow"));
    let mut holder = Track::default();
    for (tick, handle) in life.unsigned("m_hOwnerEntity").0 {
        holder.push(tick, entities.player(handle, tick));
    }
    let mut lying = Track::default();
    for (tick, [x, y, z]) in life.positions() {
        if holder.at(tick).copied().flatten().is_some() {
            continue;
        }
        let turned = life
            .at("CBodyComponentBaseAnimGraph.m_angRotation", tick)
            .and_then(entities::as_vector)
            .unwrap_or_default();
        lying.push(tick, [x, y, z, turned[0], turned[1], turned[2]].map(tenths));
    }
    let mut reserve = Track::default();
    for (tick, ammo) in life.list("m_pReserveAmmo") {
        reserve.push(
            tick,
            ammo.first()
                .copied()
                .and_then(entities::as_i32)
                .unwrap_or(0),
        );
    }
    Item {
        definition,
        name: definition_name(definition),
        paint: entities::paint(&attributes),
        stat_trak: attributes.get(&80).copied(),
        stickers: entities::stickers(&attributes),
        charm: entities::charm(&attributes),
        name_tag: match life.last("m_szCustomName") {
            Some(parser::second_pass::variants::Variant::String(name)) => name.clone(),
            _ => String::new(),
        },
        first_owner: (first_owner != 0).then_some(PlayerId(first_owner)),
        holder,
        clip: life.unsigned("m_iClip1"),
        reserve,
        reloading: life.flag("m_bInReload"),
        silenced: life.flag("m_bSilencerOn"),
        lying,
        from: life.from,
        to: life.to,
    }
}

fn grenade(life: &Life, entities: &Entities) -> Option<Grenade> {
    let incendiary = life
        .last("m_bIsIncGrenade")
        .and_then(entities::as_bool)
        .unwrap_or(false);
    let kind = match life.class.as_str() {
        "CSmokeGrenadeProjectile" => GrenadeKind::Smoke,
        "CFlashbangProjectile" => GrenadeKind::Flash,
        "CHEGrenadeProjectile" => GrenadeKind::He,
        "CMolotovProjectile" if incendiary => GrenadeKind::Incendiary,
        "CMolotovProjectile" => GrenadeKind::Molotov,
        "CDecoyProjectile" => GrenadeKind::Decoy,
        _ => return None,
    };
    let vector = |name: &'static str| {
        life.last(name)
            .and_then(entities::as_vector)
            .unwrap_or_default()
    };
    let mut path = Vec::new();
    for (tick, point) in life.positions() {
        let [x, y, z] = rounded(point);
        if path
            .last()
            .is_none_or(|(_, a, b, c)| [*a, *b, *c] != [x, y, z])
        {
            path.push((tick, x, y, z));
        }
    }
    let cloud = life
        .voxels
        .as_ref()
        .and_then(|voxels| smoke::Cloud::new(voxels));
    let position = path
        .last()
        .map(|(_, x, y, z)| [*x, *y, *z])
        .unwrap_or_default();
    // A fire grenade is gone the moment it breaks; the others report it themselves.
    let burst = matches!(kind, GrenadeKind::Molotov | GrenadeKind::Incendiary) && life.ended;
    let thrower = life
        .changes("m_hThrower")
        .iter()
        .rev()
        .find_map(|(tick, handle)| entities.player(entities::as_u32(handle)?, *tick));
    Some(Grenade {
        kind,
        thrower,
        thrown: life.from,
        origin: rounded(vector("m_vInitialPosition")),
        velocity: rounded(vector("m_vInitialVelocity")),
        path,
        bounces: life
            .signed("m_nBounces")
            .0
            .iter()
            .filter(|(_, count)| *count > 0)
            .map(|(tick, _)| *tick)
            .collect(),
        popped: burst.then_some(life.to),
        position,
        ended: life.to,
        cloud,
        entity: life.entity,
    })
}

fn fire(life: &Life, entities: &Entities) -> Option<Fire> {
    let count = life
        .signed("m_fireCount")
        .0
        .iter()
        .map(|(_, count)| *count)
        .max()?;
    let mut flames = Vec::new();
    for index in 0..u16::try_from(count).ok()? {
        let Some(at) = life
            .element("m_firePositions", index)
            .last()
            .and_then(|(_, at)| entities::as_vector(at))
        else {
            continue;
        };
        let mut from = None;
        let mut to = life.to;
        for (tick, burning) in life.element("m_bFireIsBurning", index) {
            match (entities::as_bool(burning), from) {
                (Some(true), None) => from = Some(*tick),
                (Some(false), Some(_)) => {
                    to = *tick;
                    break;
                }
                _ => {}
            }
        }
        if let Some(from) = from {
            flames.push(Flame {
                at: rounded(at),
                from,
                to,
            });
        }
    }
    let thrower = life
        .changes("m_hOwnerEntity")
        .iter()
        .rev()
        .find_map(|(tick, handle)| entities.player(entities::as_u32(handle)?, *tick));
    let from = flames.iter().map(|flame| flame.from).min()?;
    let to = flames.iter().map(|flame| flame.to).max()?;
    Some(Fire {
        thrower,
        from,
        to,
        flames,
    })
}

fn planted_bomb(life: &Life) -> Option<PlantedBomb> {
    let (_, at) = life.positions().pop()?;
    let site = life
        .last("m_nBombSite")
        .and_then(entities::as_i32)
        .unwrap_or(0);
    Some(PlantedBomb {
        from: life.from,
        to: life.to,
        site: if site == 1 { 'B' } else { 'A' },
        at: rounded(at),
        angles: life
            .last("CBodyComponentBaseAnimGraph.m_angRotation")
            .and_then(entities::as_vector)
            .unwrap_or_default(),
        seconds: life
            .last("m_flTimerLength")
            .and_then(entities::as_f32)
            .unwrap_or(40.0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_track_keeps_the_value_a_range_starts_with() {
        let track = Track(vec![(10, 'a'), (20, 'b'), (30, 'c')]);
        assert_eq!(track.at(9), None);
        assert_eq!(track.at(20), Some(&'b'));
        assert_eq!(track.between(15, 25).0, vec![(15, 'a'), (20, 'b')]);
        assert_eq!(track.between(20, 40).0, vec![(20, 'b'), (30, 'c')]);
        assert_eq!(track.between(1, 5).0, vec![]);
    }
}
