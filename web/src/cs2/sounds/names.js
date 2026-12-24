// The game's names for the sounds a round can hold. Demos only keep a hash of
// them, and the exporter takes no other sounds out of CS2 than these.

/** What can be stood on, as the names of steps have it. */
const GROUND = `Cardboard Carpet Ceiling_Tile ChainLink Concrete Default Dirt Drywall Flesh Foliage Glass GlassBottle Grass Gravel Grenade Ladder MetalBarrel MetalGrate MetalRailing
  MetalVehicle MetalVent Mud Plastic_Barrel Plastic_Box Plastic_autoCover Plastic_milkCrate PlayerFlesh Rubber Sand Slime SlipperySlime Snow SolidMetal Tile Water WaterVol Weapon Wet_Sand WetConcrete
  WetMud WetTile Wood WoodBox Wood_Basket Wood_Crate Wood_Ladder Wood_Panel Wood_Solid`.split(/\s+/);

/** What the server has everyone play. */
const PLAYED = `Default.WalkJump Default.Land Gear.JumpLand.CT Gear.JumpLand.T WetPuddle.Splash WetTile.Splash Land_Wet.Splash Player.Wade Player.DamageFall Player.DamageFall.Fem
  Player.Death Player.DeathFem Player.DeathTaser Player.DeathTaser_F Player.BurnDamage Player.BurnDamageKevlar Player.DamageKevlar Player.DamageGrenadeBounce
  Player.PickupWeapon Player.PickupWeaponAudible Player.PickupGrenadeAudible Player.PickupC4 Player.EquipArmor_CT Player.EquipArmor_T BaseCombatCharacter.AmmoPickup
  Weapon_Knife.HitWall Weapon_AWP.Zoom Weapon_SSG08.Zoom Weapon_SCAR20.Zoom Weapon_G3SG1.Zoom Weapon_AUG.ZoomIn Weapon_sg556.ZoomIn
  Flashbang.Bounce HEGrenade.Bounce SmokeGrenade.Bounce SmokeGrenade.Bounce_Can Molotov.Bounce IncGrenade.Bounce IncGrenade.Bounce_M BaseGrenade.JumpThrowM BaseGrenade.JumpThrowF
  Flashbang.Explode BaseGrenade.Explode BaseSmokeEffect.Sound SmokeGrenade.Clear Molotov.Throw.Loop IncGrenade.Throw.Loop Molotov.Start IncGrenade.Start Molotov.StartFailed IncGrenade.StartFailed
  Molotov.Extinguish Inferno.Fire.Ignite Inferno.Loop Inferno.FadeOut c4.initiate c4.plantquiet c4.disarmstart c4.disarmfinish c4.shockwave.boom
  weapon.Heavy.Impact weapon.Pistol.Impact weapon.SMG.Impact weapon.Rifle.Impact weapon.C4.Impact weapon.Shotgun.Impact weapon.Molotov.Impact weapon.Flashbang.Impact weapon.Sniper.Impact
  weapon.HEGrenade.Impact weapon.Incendiary.Impact weapon.Knife.Impact defuser.Impact Paintcan.ImpactHard Rock.ImpactHard Rock.ImpactSoft Breakable.Metal Breakable.Glass Glass.Break Glass.BulletImpact
  Wood_Panel.Break Wood_Plank.Break Wood_Crate.Break Pottery.Break Door.de_nuke_unlock_01 Door.de_nuke_unlock_02 Door.de_nuke_unlock_03 Door.de_nuke_move_01 Door.de_nuke_move_02 Door.de_nuke_move_03
  Door.de_nuke_full_close_01 Door.de_nuke_full_close_02 Door.de_nuke_full_close_03 Door.de_nuke_full_open_01 Door.de_nuke_full_open_02 Door.de_nuke_full_open_03
  Door.de_vertigo_full_close Door.de_vertigo_full_open Door.de_vertigo_start_close Door.de_vertigo_start_open Door.wood_full_close Door.wood_full_open Door.wood_start_open Door.wood_start_close
  Chicken.Death Chicken.Panic Chicken.Idle Chicken.FlapWings`.split(/\s+/);

/** Hits, which the shooter and whoever is hit hear differently from everyone else. */
const HITS = ["DamageBody", "DamageBodyArmor", "DamageHeadShot", "DamageHeadShotArmor", "DeathBody", "DeathBodyArmor", "DeathHeadShot", "DeathHeadShotArmor"];
export const ONLOOKER = ".Onlooker", SHOOTER = ".AttackerFeedback", VICTIM = ".Victim";

/** What guns sound like, by the game's names for them, silenced second. Demos only have the shots of decoys. */
export const SHOTS = {
  deagle: ["Weapon_DEagle.Single"], elite: ["Weapon_ELITE.Single"], fiveseven: ["Weapon_FiveSeven.Single"], glock: ["Weapon_Glock.Single"], hkp2000: ["Weapon_hkp2000.Single"], p250: ["Weapon_P250.Single"],
  tec9: ["Weapon_tec9.Single"], cz75a: ["Weapon_CZ75A.Single"], revolver: ["Weapon_Revolver.Single"], usp_silencer: ["Weapon_USP.Single", "Weapon_USP.SilencedShot"], taser: ["Weapon_Taser.Single"],
  ak47: ["Weapon_AK47.Single"], aug: ["Weapon_AUG.Single"], famas: ["Weapon_FAMAS.Single"], galilar: ["Weapon_GalilAR.Single"], m4a1: ["Weapon_M4A4.Single"], m4a1_silencer: ["Weapon_M4A1.Single", "Weapon_M4A1.Silenced"],
  sg556: ["Weapon_sg556.Single"], awp: ["Weapon_AWP.Single"], ssg08: ["Weapon_SSG08.Single"], g3sg1: ["Weapon_G3SG1.Single"], scar20: ["Weapon_SCAR20.Single"],
  mac10: ["Weapon_MAC10.Single"], mp5sd: ["Weapon_MP5.Single"], mp7: ["Weapon_MP7.Single"], mp9: ["Weapon_MP9.Single"], bizon: ["Weapon_bizon.Single"], p90: ["Weapon_P90.Single"], ump45: ["Weapon_UMP45.Single"],
  mag7: ["Weapon_Mag7.Single"], nova: ["Weapon_Nova.Single"], sawedoff: ["Weapon_Sawedoff.Single"], xm1014: ["Weapon_XM1014.Single"], m249: ["Weapon_M249.Single"], negev: ["Weapon_Negev.Single"],
};
/** Letting go of a scope; looking into one is in Demos. */
export const ZOOM_OUT = { awp: "Weapon_AWP.ZoomOut", ssg08: "Weapon_SSG08.Zoom", g3sg1: "Weapon_G3SG1.ZoomOut", scar20: "Weapon_SCAR20.Zoom", aug: "Weapon_AUG.ZoomOut", sg556: "Weapon_sg556.ZoomOut" };

/** What is worked out from the round itself, since each game does so too. */
export const WORKED_OUT = {
  supersonic: "BulletBy.Supersonic.Crack", subsonic: "BulletBy.Subsonic",
  taken: "Player.PickupC4",
  beep: "C4.PlantSound", hurry: "C4.PlantSound_10sec", warning: "C4.ExplodeWarning", trip: "C4.ExplodeTriggerTrip", explode: "c4.explode", near: "c4.explode.close",
  nearlyEmpty: "Default.NearlyEmpty", empty: "Default.ClipEmpty_Rifle",
  ring: ["Flashbang.Ring.Long", "Flashbang.Ring.Medium", "Flashbang.Ring.Short"],
  planted: "Announcer.BombPlanted.CS2_Classic", defused: "Announcer.BombDefused.CS2_Classic", CT: "Announcer.CTWin.CS2_Classic", T: "Announcer.TWin.CS2_Classic",
};

/** Every name a Demo can hold that is worth playing. */
export const HEARD = [...["CT", "T", "Land"].flatMap((who) => GROUND.map((what) => `${who}_${what}.StepLeft`)), ...PLAYED, ...HITS.map((hit) => `Player.${hit}${ONLOOKER}`), ...Object.values(SHOTS).flat()];

/** All that has to be taken out of the game, other than what guns bring along. */
export const WANTED = [...HEARD, ...HITS.flatMap((hit) => [`Player.${hit}${SHOOTER}`, `Player.${hit}${VICTIM}`]), ...Object.values(ZOOM_OUT), ...Object.values(WORKED_OUT).flat()];

/** MurmurHash2 of the lower-case name, seeded with "SRC2". */
export function hashOf(name) {
  const bytes = new TextEncoder().encode(name.toLowerCase()), prime = 0x5bd1e995;
  let hash = 0x53524332 ^ bytes.length, at = 0;
  for (; bytes.length - at >= 4; at += 4) {
    let part = Math.imul(bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24), prime);
    part = Math.imul(part ^ (part >>> 24), prime);
    hash = Math.imul(hash, prime) ^ part;
  }
  const left = bytes.length - at;
  if (left > 2) hash ^= bytes[at + 2] << 16;
  if (left > 1) hash ^= bytes[at + 1] << 8;
  if (left > 0) hash = Math.imul(hash ^ bytes[at], prime);
  hash = Math.imul(hash ^ (hash >>> 13), prime);
  return (hash ^ (hash >>> 15)) >>> 0;
}

const NAMES = new Map(HEARD.map((name) => [hashOf(name), name]));
/** The name behind a hash in a Demo, or undefined for what is not played: voices mostly. */
export const nameOf = (hash) => NAMES.get(hash);
