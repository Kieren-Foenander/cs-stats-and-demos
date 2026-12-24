/** A quiet bed of each map, under sounds/ambient of the game; what is not here gets the last one. */
const BEDS = {
  de_cache: "cache/cache_outside_muted", de_nuke: "nuke/air_02", de_dust2: "dust2/wind_thin_01", de_anubis: "anubis/wind_low_amb", de_train: "train/train_warehouse_loop",
  de_vertigo: "vertigo/vertigo_wind_01", cs_office: "office/office_outside_wind_01", cs_italy: "italy/italy_outdoors_01", other: "common/backgrounds/bg_outside_01",
};
/** What a map sounds like when nothing happens: the name of a sound of the game. */
export const airOf = (map) => `ambient/${BEDS[map] ?? BEDS.other}`;
