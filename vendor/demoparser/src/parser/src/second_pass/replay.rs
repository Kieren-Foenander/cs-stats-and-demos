use crate::second_pass::variants::Variant;
use ahash::AHashMap;
use csgoproto::CMsgSosStartSoundEvent;
use prost::Message;

/// Field number of an entity's creation. Its value is `serial << 32 | class`, where
/// `class` indexes [`ReplayLog::classes`].
pub const CREATED: u8 = 0;
/// Field number of an entity's removal.
pub const DELETED: u8 = u8::MAX;
/// Index of a change to a list's length rather than to one of its values.
pub const LENGTH: u16 = u16::MAX;

/// Networked fields a replay needs, by the kind of entity that carries them. A field's
/// number is its position in this list plus one.
const FIELDS: &[(Kind, &str)] = &[
    (Kind::Pawn, "m_ArmorValue"),
    (Kind::Pawn, "m_iHealth"),
    (Kind::Pawn, "m_hController"),
    (Kind::Pawn, "m_bIsScoped"),
    (Kind::Pawn, "m_bIsDefusing"),
    (Kind::Pawn, "m_bIsWalking"),
    (Kind::Pawn, "m_bLeftHanded"),
    (Kind::Pawn, "m_bIsBuyMenuOpen"),
    (Kind::Pawn, "m_flFlashDuration"),
    (Kind::Pawn, "m_flFlashMaxAlpha"),
    (Kind::Pawn, "m_flDeathTime"),
    (Kind::Pawn, "m_vRagdollDamageForce"),
    (Kind::Pawn, "m_flViewmodelFOV"),
    (Kind::Pawn, "m_flViewmodelOffsetX"),
    (Kind::Pawn, "m_flViewmodelOffsetY"),
    (Kind::Pawn, "m_flViewmodelOffsetZ"),
    (Kind::Pawn, "m_hGroundEntity"),
    (Kind::Pawn, "m_iItemDefinitionIndex"),
    (Kind::Pawn, "m_iTeamNum"),
    (Kind::Pawn, "m_szLastPlaceName"),
    (Kind::Pawn, "m_unCurrentEquipmentValue"),
    (Kind::Pawn, "m_unFreezetimeEndEquipmentValue"),
    (Kind::Pawn, "m_unRoundStartEquipmentValue"),
    (Kind::Pawn, "m_vecPlayerPatchEconIndices"),
    (Kind::Pawn, "CBodyComponentBaseAnimGraph.m_hModel"),
    (Kind::Pawn, "CBodyComponentBaseAnimGraph.m_MeshGroupMask"),
    (Kind::Pawn, "CCSPlayer_AimPunchServices.m_predictableBaseAngle"),
    (Kind::Pawn, "CCSPlayer_AimPunchServices.m_predictableBaseAngleVel"),
    (Kind::Pawn, "CCSPlayer_AimPunchServices.m_predictableBaseTick"),
    (Kind::Pawn, "CCSPlayer_AimPunchServices.m_unpredictableBaseAngle"),
    (Kind::Pawn, "CCSPlayer_AimPunchServices.m_unpredictableBaseTick"),
    (Kind::Pawn, "CCSPlayer_CameraServices.m_vecCsViewPunchAngle"),
    (Kind::Pawn, "CCSPlayer_CameraServices.m_nCsViewPunchAngleTick"),
    (Kind::Pawn, "CCSPlayer_CameraServices.m_iFOV"),
    (Kind::Pawn, "CCSPlayer_CameraServices.m_iFOVStart"),
    (Kind::Pawn, "CCSPlayer_CameraServices.m_flFOVTime"),
    (Kind::Pawn, "CCSPlayer_CameraServices.m_flFOVRate"),
    (Kind::Pawn, "CCSPlayer_ItemServices.m_bHasDefuser"),
    (Kind::Pawn, "CCSPlayer_ItemServices.m_bHasHelmet"),
    (Kind::Pawn, "CCSPlayer_WeaponServices.m_hActiveWeapon"),
    (Kind::Pawn, "CCSPlayer_WeaponServices.m_hMyWeapons"),
    (Kind::Pawn, "CCSPlayer_WeaponServices.m_iAmmo"),
    (Kind::Pawn, "CEconItemAttribute.m_iAttributeDefinitionIndex"),
    (Kind::Pawn, "CEconItemAttribute.m_iRawValue32"),
    (Kind::Controller, "m_steamID"),
    (Kind::Controller, "m_hPlayerPawn"),
    (Kind::Controller, "m_iCompTeammateColor"),
    (Kind::Controller, "m_iCompetitiveRanking"),
    (Kind::Controller, "m_iCompetitiveRankType"),
    (Kind::Controller, "m_iDesiredFOV"),
    (Kind::Controller, "m_iMVPs"),
    (Kind::Controller, "m_iPing"),
    (Kind::Controller, "m_nPawnCharacterDefIndex"),
    (Kind::Controller, "m_szCrosshairCodes"),
    (Kind::Controller, "CCSPlayerController_InGameMoneyServices.m_iAccount"),
    (Kind::Controller, "CCSPlayerController_InGameMoneyServices.m_iCashSpentThisRound"),
    (Kind::Controller, "CCSPlayerController_InGameMoneyServices.m_iStartAccount"),
    (Kind::Rules, "CCSGameRules.m_iConsecutiveCTLoses"),
    (Kind::Rules, "CCSGameRules.m_iConsecutiveTerroristLoses"),
    (Kind::Rules, "CCSGameRules.m_iNumConsecutiveCTLoses"),
    (Kind::Rules, "CCSGameRules.m_iNumConsecutiveTerroristLoses"),
    (Kind::Rules, "CCSGameRules.m_iRoundTime"),
    (Kind::Rules, "CCSGameRules.m_eRoundWinReason"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_cellX"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_cellY"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_cellZ"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_vecX"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_vecY"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_vecZ"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_angRotation"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_hModel"),
    (Kind::Thing, "CBodyComponentBaseAnimGraph.m_MeshGroupMask"),
    (Kind::Thing, "CBodyComponentBaseModelEntity.m_cellX"),
    (Kind::Thing, "CBodyComponentBaseModelEntity.m_cellY"),
    (Kind::Thing, "CBodyComponentBaseModelEntity.m_cellZ"),
    (Kind::Thing, "CBodyComponentBaseModelEntity.m_vecX"),
    (Kind::Thing, "CBodyComponentBaseModelEntity.m_vecY"),
    (Kind::Thing, "CBodyComponentBaseModelEntity.m_vecZ"),
    (Kind::Thing, "m_hOwnerEntity"),
    (Kind::Thing, "m_hThrower"),
    (Kind::Thing, "m_nBounces"),
    (Kind::Thing, "m_vInitialPosition"),
    (Kind::Thing, "m_vInitialVelocity"),
    (Kind::Thing, "m_bIsIncGrenade"),
    (Kind::Thing, "m_nExplodeEffectTickBegin"),
    (Kind::Thing, "m_vecExplodeEffectOrigin"),
    (Kind::Thing, "m_bDidSmokeEffect"),
    (Kind::Thing, "m_nSmokeEffectTickBegin"),
    (Kind::Thing, "m_vSmokeDetonationPos"),
    (Kind::Thing, "m_vSmokeColor"),
    (Kind::Thing, "m_nRandomSeed"),
    (Kind::Thing, "m_nVoxelFrameDataSize"),
    (Kind::Thing, "m_nVoxelUpdate"),
    (Kind::Thing, "m_VoxelFrameData"),
    (Kind::Thing, "m_firePositions"),
    (Kind::Thing, "m_bFireIsBurning"),
    (Kind::Thing, "m_BurnNormal"),
    (Kind::Thing, "m_fireCount"),
    (Kind::Thing, "m_nInfernoType"),
    (Kind::Thing, "m_bInPostEffectTime"),
    (Kind::Thing, "m_bStartedArming"),
    (Kind::Thing, "m_fArmedTime"),
    (Kind::Thing, "m_bBombTicking"),
    (Kind::Thing, "m_nBombSite"),
    (Kind::Thing, "m_flC4Blow"),
    (Kind::Thing, "m_flTimerLength"),
    (Kind::Thing, "m_flDefuseLength"),
    (Kind::Thing, "m_flDefuseCountDown"),
    (Kind::Thing, "m_bBeingDefused"),
    (Kind::Thing, "m_bBombDefused"),
    (Kind::Thing, "m_hBombDefuser"),
    (Kind::Thing, "m_bHasExploded"),
    (Kind::Thing, "m_iItemDefinitionIndex"),
    (Kind::Thing, "m_iEntityQuality"),
    (Kind::Thing, "m_iClip1"),
    (Kind::Thing, "m_pReserveAmmo"),
    (Kind::Thing, "m_bInReload"),
    (Kind::Thing, "m_bSilencerOn"),
    (Kind::Thing, "m_zoomLevel"),
    (Kind::Thing, "m_szCustomName"),
    (Kind::Thing, "m_OriginalOwnerXuidLow"),
    (Kind::Thing, "m_OriginalOwnerXuidHigh"),
    (Kind::Thing, "CEconItemAttribute.m_iAttributeDefinitionIndex"),
    (Kind::Thing, "CEconItemAttribute.m_iRawValue32"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Pawn,
    Controller,
    Rules,
    Thing,
}

fn kind_of(class: &str) -> Option<Kind> {
    match class {
        "CCSPlayerPawn" => Some(Kind::Pawn),
        "CCSPlayerController" => Some(Kind::Controller),
        "CCSGameRulesProxy" => Some(Kind::Rules),
        "CInferno" | "CPlantedC4" | "CC4" | "CAK47" | "CDEagle" | "CFlashbang" => Some(Kind::Thing),
        _ if class.contains("Player") => None,
        _ if class.starts_with("CWeapon") || class.starts_with("CKnife") => Some(Kind::Thing),
        _ if class.ends_with("Projectile") || class.ends_with("Grenade") => Some(Kind::Thing),
        _ => None,
    }
}

/// Whether changes to entities of this class are kept.
pub fn follows(class: &str) -> bool {
    kind_of(class).is_some()
}

/// The number of a networked field, or `CREATED` when a replay does not need it.
pub fn field_number(full_name: &str) -> u8 {
    let Some((class, field)) = full_name.split_once('.') else {
        return CREATED;
    };
    let Some(kind) = kind_of(class) else {
        return CREATED;
    };
    FIELDS
        .iter()
        .position(|(wanted, name)| *wanted == kind && *name == field)
        .map_or(CREATED, |index| index as u8 + 1)
}

/// The name of a field number, without its class.
pub fn field_name(number: u8) -> &'static str {
    match usize::from(number).checked_sub(1).and_then(|index| FIELDS.get(index)) {
        Some((_, name)) => name,
        None => "",
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReplayChange {
    pub tick: i32,
    pub entity: i32,
    pub field: u8,
    /// Position inside the innermost list that holds the value.
    pub index: u16,
    /// Position inside the list around that one, for lists of structures.
    pub outer: u16,
    pub value: Variant,
}

/// A sound the server had every client play.
#[derive(Debug, Clone, PartialEq)]
pub struct SoundStart {
    pub tick: i32,
    /// MurmurHash2 of the lower-case name of the sound event, seeded with "SRC2".
    pub name: u32,
    pub entity: i32,
    /// Where it comes from, when that is not simply the entity.
    pub at: Option<[f32; 3]>,
}

impl SoundStart {
    pub fn new(tick: i32, bytes: &[u8]) -> Option<Self> {
        let sound = CMsgSosStartSoundEvent::decode(bytes).ok()?;
        Some(Self {
            tick,
            name: sound.soundevent_hash?,
            entity: sound.source_entity_index(),
            at: position(sound.packed_params.as_deref().unwrap_or_default()),
        })
    }
}

/// Parameters follow each other as a hashed name, a type, a length and the value.
fn position(mut parameters: &[u8]) -> Option<[f32; 3]> {
    const POSITION: u32 = 0x5A7C_CE4D;
    const HEADER: usize = 7;
    while parameters.len() >= HEADER {
        let name = u32::from_le_bytes(parameters[..4].try_into().ok()?);
        let length = usize::from(u16::from_le_bytes([parameters[5], parameters[6]]));
        let value = parameters.get(HEADER..HEADER + length)?;
        if name == POSITION && length == 12 {
            return Some(std::array::from_fn(|axis| {
                f32::from_le_bytes(std::array::from_fn(|byte| value[axis * 4 + byte]))
            }));
        }
        parameters = &parameters[HEADER + length..];
    }
    None
}

/// Every networked change a replay needs, in the order the demo holds them.
///
/// The second pass parses parts of the demo side by side, and each part starts by
/// creating every living entity again. A creation that repeats a serial number and
/// class therefore continues the same entity.
#[derive(Debug, Clone, Default)]
pub struct ReplayLog {
    pub classes: Vec<String>,
    pub changes: Vec<ReplayChange>,
    pub sounds: Vec<SoundStart>,
}

impl ReplayLog {
    pub fn class(&mut self, name: &str) -> u32 {
        match self.classes.iter().position(|class| class == name) {
            Some(index) => index as u32,
            None => {
                self.classes.push(name.to_owned());
                self.classes.len() as u32 - 1
            }
        }
    }

    pub fn extend(&mut self, other: ReplayLog) {
        let remap: AHashMap<u32, u32> = other
            .classes
            .iter()
            .enumerate()
            .map(|(index, name)| (index as u32, self.class(name)))
            .collect();
        self.sounds.extend(other.sounds);
        self.changes.reserve(other.changes.len());
        self.changes.extend(other.changes.into_iter().map(|mut change| {
            if change.field == CREATED {
                if let Variant::U64(value) = change.value {
                    let class = remap[&(value as u32)];
                    change.value = Variant::U64(value >> 32 << 32 | u64::from(class));
                }
            }
            change
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_fields_by_the_kind_of_entity() {
        let owner = field_number("CAK47.m_hOwnerEntity");
        assert_eq!(field_name(owner), "m_hOwnerEntity");
        assert_eq!(field_number("CSmokeGrenadeProjectile.m_hOwnerEntity"), owner);
        assert_eq!(field_number("CCSPlayerPawn.m_hOwnerEntity"), CREATED);
        assert_eq!(field_number("CChicken.m_hOwnerEntity"), CREATED);
        assert!(FIELDS.len() < usize::from(DELETED));
    }

    #[test]
    fn finds_where_a_sound_comes_from() {
        let mut parameters = vec![0x41, 0xE1, 0x1B, 0xD9, 2, 4, 0, 1, 2, 3, 4];
        assert_eq!(position(&parameters), None);
        parameters.extend([0x4D, 0xCE, 0x7C, 0x5A, 10, 12, 0]);
        parameters.extend([1.0_f32, -2.0, 3.5].into_iter().flat_map(f32::to_le_bytes));
        assert_eq!(position(&parameters), Some([1.0, -2.0, 3.5]));
        assert_eq!(position(&parameters[..parameters.len() - 1]), None);
    }

    #[test]
    fn joined_parts_agree_on_classes() {
        let created = |log: &mut ReplayLog, class: &str| {
            let value = Variant::U64(7 << 32 | u64::from(log.class(class)));
            log.changes.push(ReplayChange { tick: 1, entity: 9, field: CREATED, index: 0, outer: 0, value });
        };
        let mut first = ReplayLog::default();
        created(&mut first, "CInferno");
        let mut second = ReplayLog::default();
        created(&mut second, "CC4");
        created(&mut second, "CInferno");
        first.extend(second);
        let classes: Vec<_> = first
            .changes
            .iter()
            .map(|change| match change.value {
                Variant::U64(value) => (value >> 32, first.classes[value as u32 as usize].as_str()),
                _ => unreachable!(),
            })
            .collect();
        assert_eq!(classes, vec![(7, "CInferno"), (7, "CC4"), (7, "CInferno")]);
    }
}
