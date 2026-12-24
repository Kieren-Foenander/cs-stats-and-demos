// The game's own icons for what players carry and kill with.
import { h } from "./ui.js";

/** The game's names, which its icons share, by its item numbers. */
export const ITEMS = {
  1: "deagle", 2: "elite", 3: "fiveseven", 4: "glock", 7: "ak47", 8: "aug", 9: "awp", 10: "famas", 11: "g3sg1", 13: "galilar", 14: "m249", 16: "m4a1", 17: "mac10", 19: "p90", 23: "mp5sd",
  24: "ump45", 25: "xm1014", 26: "bizon", 27: "mag7", 28: "negev", 29: "sawedoff", 30: "tec9", 31: "taser", 32: "hkp2000", 33: "mp7", 34: "mp9", 35: "nova", 36: "p250", 38: "scar20",
  39: "sg556", 40: "ssg08", 42: "knife", 43: "flashbang", 44: "hegrenade", 45: "smokegrenade", 46: "molotov", 47: "decoy", 48: "incgrenade", 49: "c4", 59: "knife_t", 60: "m4a1_silencer",
  61: "usp_silencer", 63: "cz75a", 64: "revolver", 500: "bayonet", 503: "knife_css", 505: "knife_flip", 506: "knife_gut", 507: "knife_karambit", 508: "knife_m9_bayonet", 509: "knife_tactical",
  512: "knife_falchion", 514: "knife_survival_bowie", 515: "knife_butterfly", 516: "knife_push", 517: "knife_cord", 518: "knife_canis", 519: "knife_ursus", 520: "knife_gypsy_jackknife",
  521: "knife_outdoor", 522: "knife_stiletto", 523: "knife_widowmaker", 525: "knife_skeleton", 526: "knife_kukri",
};
/** Icon names by what Demos call the guns people shoot each other with. */
const NAMED = {
  "Desert Eagle": "deagle", "Dual Berettas": "elite", "Five-SeveN": "fiveseven", "Glock-18": "glock", "AK-47": "ak47", AUG: "aug", AWP: "awp", FAMAS: "famas", G3SG1: "g3sg1", "Galil AR": "galilar",
  M249: "m249", M4A4: "m4a1", "MAC-10": "mac10", P90: "p90", "MP5-SD": "mp5sd", "UMP-45": "ump45", XM1014: "xm1014", "PP-Bizon": "bizon", "MAG-7": "mag7", Negev: "negev", "Sawed-Off": "sawedoff",
  "Tec-9": "tec9", "Zeus x27": "taser", P2000: "hkp2000", MP7: "mp7", MP9: "mp9", Nova: "nova", P250: "p250", "SCAR-20": "scar20", "SG 553": "sg556", "SSG 08": "ssg08", "M4A1-S": "m4a1_silencer",
  "USP-S": "usp_silencer", "CZ75-Auto": "cz75a", "R8 Revolver": "revolver", "High Explosive Grenade": "hegrenade", Flashbang: "flashbang", "Smoke Grenade": "smokegrenade", Molotov: "molotov",
  "Incendiary Grenade": "incgrenade", "Decoy Grenade": "decoy", "C4 Explosive": "c4",
};
export const iconNamed = (name) => NAMED[name] ?? "knife";
export const BOMB = 49;
const PISTOLS = new Set([1, 2, 3, 4, 30, 32, 36, 61, 63, 64]);
const GRENADES = new Set([43, 44, 45, 46, 47, 48]);

export const iconOf = ({ definition }) => ITEMS[definition] ?? "knife";
export const isGrenade = ({ definition }) => GRENADES.has(definition);
export const isPistol = ({ definition }) => PISTOLS.has(definition);
export const isMain = ({ definition }) => definition < 65 && !PISTOLS.has(definition) && !GRENADES.has(definition) && ![31, 42, 49, 59].includes(definition);

/** `folder` is equipment, ui or kill. */
export const icon = (name, label = "", folder = "equipment") => h("img", { class: "icon", src: `/api/icon/${folder}/${name}.svg`, alt: label, title: label || null, draggable: "false", loading: "eager" });
