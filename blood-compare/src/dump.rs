//! Every value of the Rust parser's Match Facts and Replay, as columns.

use crate::columns::Columns;
use crate::match_facts::{MatchFacts, PlayerId, Side};
use crate::replay::{BombMoment, Charm, GrenadeKind, Item, Paint, PlayerTracks, Replay, Track};

fn side(side: Side) -> u8 {
    match side {
        Side::Terrorist => 2,
        Side::CounterTerrorist => 3,
        Side::Unknown => 0,
    }
}

/// Nobody is zero, which no player can be.
fn id(id: Option<PlayerId>) -> u64 {
    id.map_or(0, |id| id.0)
}

pub fn columns(facts: &MatchFacts) -> Columns<'static> {
    let mut out = Columns::default();
    out.add_text("match.map", [&facts.map]);
    out.add("match.tick_rows", [facts.tick_rows as u64]);

    let players = &facts.players;
    out.add("players.steam_id", players.iter().map(|x| x.steam_id.0));
    out.add_text("players.name", players.iter().map(|x| &x.name));

    let rounds = &facts.rounds;
    out.add("rounds.number", rounds.iter().map(|x| x.number as u32));
    out.add("rounds.start_tick", rounds.iter().map(|x| x.start_tick));
    out.add_some("rounds.freeze_end_tick", rounds.iter().map(|x| x.freeze_end_tick));
    out.add("rounds.end_tick", rounds.iter().map(|x| x.end_tick));
    out.add("rounds.official_end_tick", rounds.iter().map(|x| x.official_end_tick));
    out.add("rounds.winner", rounds.iter().map(|x| side(x.winner)));
    out.add_text("rounds.reason", rounds.iter().map(|x| &x.reason));

    let kills = &facts.kills;
    out.add("kills.tick", kills.iter().map(|x| x.tick));
    out.add("kills.attacker", kills.iter().map(|x| id(x.attacker)));
    out.add("kills.victim", kills.iter().map(|x| id(x.victim)));
    out.add("kills.assister", kills.iter().map(|x| id(x.assister)));
    out.add("kills.attacker_side", kills.iter().map(|x| side(x.attacker_side)));
    out.add("kills.victim_side", kills.iter().map(|x| side(x.victim_side)));
    out.add_text("kills.weapon", kills.iter().map(|x| &x.weapon));
    out.add("kills.headshot", kills.iter().map(|x| u8::from(x.headshot)));
    out.add("kills.through_smoke", kills.iter().map(|x| u8::from(x.through_smoke)));
    out.add("kills.through_wall", kills.iter().map(|x| u8::from(x.through_wall)));
    out.add("kills.no_scope", kills.iter().map(|x| u8::from(x.no_scope)));
    out.add("kills.attacker_blind", kills.iter().map(|x| u8::from(x.attacker_blind)));
    out.add("kills.flash_assist", kills.iter().map(|x| u8::from(x.flash_assist)));

    let damages = &facts.damages;
    out.add("damages.tick", damages.iter().map(|x| x.tick));
    out.add("damages.attacker", damages.iter().map(|x| id(x.attacker)));
    out.add("damages.victim", damages.iter().map(|x| id(x.victim)));
    out.add("damages.attacker_side", damages.iter().map(|x| side(x.attacker_side)));
    out.add("damages.victim_side", damages.iter().map(|x| side(x.victim_side)));
    out.add_text("damages.weapon", damages.iter().map(|x| &x.weapon));
    out.add("damages.health_damage", damages.iter().map(|x| x.health_damage));

    let blinds = &facts.blinds;
    out.add("blinds.tick", blinds.iter().map(|x| x.tick));
    out.add("blinds.attacker", blinds.iter().map(|x| id(x.attacker)));
    out.add("blinds.victim", blinds.iter().map(|x| id(x.victim)));
    out.add("blinds.attacker_side", blinds.iter().map(|x| side(x.attacker_side)));
    out.add("blinds.victim_side", blinds.iter().map(|x| side(x.victim_side)));
    out.add("blinds.duration_seconds", blinds.iter().map(|x| x.duration_seconds));

    let shots = &facts.shots;
    out.add("shots.tick", shots.iter().map(|x| x.tick));
    out.add("shots.player", shots.iter().map(|x| id(x.player)));
    out.add("shots.side", shots.iter().map(|x| side(x.side)));
    out.add_text("shots.weapon", shots.iter().map(|x| &x.weapon));

    let bullets = &facts.bullets;
    out.add("bullets.tick", bullets.iter().map(|x| x.tick));
    out.add("bullets.player", bullets.iter().map(|x| id(x.player)));
    out.add_some("bullets.item_definition", bullets.iter().map(|x| x.item_definition));
    out.add("bullets.origin", bullets.iter().flat_map(|x| x.origin));
    out.add("bullets.angles", bullets.iter().flat_map(|x| x.angles));
    out.add_some("bullets.seed", bullets.iter().map(|x| x.seed));
    out.add("bullets.inaccuracy", bullets.iter().map(|x| x.inaccuracy));
    out.add("bullets.spread", bullets.iter().map(|x| x.spread));
    out.add("bullets.recoil_index", bullets.iter().map(|x| x.recoil_index));
    out.add_some("bullets.attack_tick", bullets.iter().map(|x| x.attack_tick));
    out.add_some("bullets.rewind_ticks", bullets.iter().map(|x| x.rewind_ticks));

    let hits = &facts.bullet_hits;
    out.add("bullet_hits.tick", hits.iter().map(|x| x.tick));
    out.add("bullet_hits.attacker", hits.iter().map(|x| id(x.attacker)));
    out.add("bullet_hits.victim", hits.iter().map(|x| id(x.victim)));
    out.add_some("bullet_hits.attack_tick", hits.iter().map(|x| x.attack_tick));
    out.add("bullet_hits.direction", hits.iter().flat_map(|x| x.direction));
    out.add("bullet_hits.distance", hits.iter().map(|x| x.distance));
    out.add("bullet_hits.penetrations", hits.iter().map(|x| x.penetrations));
    out.add("bullet_hits.hit_group", hits.iter().map(|x| x.hit_group));
    out.add("bullet_hits.damage", hits.iter().map(|x| x.damage));
    out.add("bullet_hits.kill", hits.iter().map(|x| u8::from(x.kill)));

    let ranks = &facts.ranks;
    out.add("ranks.player", ranks.iter().map(|x| id(x.player)));
    out.add("ranks.kind", ranks.iter().map(|x| x.kind));
    out.add("ranks.before", ranks.iter().map(|x| x.before));
    out.add("ranks.after", ranks.iter().map(|x| x.after));
    out.add("ranks.wins", ranks.iter().map(|x| x.wins));

    ticks(facts, &mut out);
    replay(&facts.replay, &mut out);
    out
}

fn ticks(facts: &MatchFacts, out: &mut Columns<'_>) {
    let ticks = &facts.ticks;
    let rows = || 0..ticks.len();
    out.add("ticks.tick", rows().map(|i| ticks.tick(i)));
    out.add("ticks.round", rows().map(|i| ticks.round_index(i) as u16));
    out.add("ticks.player", rows().map(|i| ticks.player(i).0));
    out.add("ticks.side", rows().map(|i| side(ticks.side(i))));
    out.add("ticks.health", rows().map(|i| ticks.health(i) as u8));
    out.add("ticks.x", rows().map(|i| ticks.origin(i)[0]));
    out.add("ticks.y", rows().map(|i| ticks.origin(i)[1]));
    out.add("ticks.z", rows().map(|i| ticks.origin(i)[2]));
    out.add("ticks.pitch", rows().map(|i| ticks.pitch(i)));
    out.add("ticks.yaw", rows().map(|i| ticks.yaw(i)));
    out.add("ticks.duck", rows().map(|i| ticks.duck_amount(i)));
    out.add("ticks.velocity", rows().map(|i| ticks.velocity(i)));
    out.add("ticks.shots_fired", rows().map(|i| ticks.shots_fired(i) as u16));
    out.add("ticks.weapon", rows().map(|i| ticks.weapon_index(i) as u16));
    out.add_text("ticks.weapon_names", ticks.weapon_names());
    out.add("ticks.spotted_count", rows().map(|i| ticks.spotted_by(i).len() as u8));
    out.add("ticks.spotted_by", rows().flat_map(|i| ticks.spotted_by(i).iter().map(|x| x.0)));
}

/// Tracks of many owners as one: how many changes each has, then all of them.
fn track<'a, T: 'a>(
    out: &mut Columns<'_>,
    name: &str,
    tracks: impl Iterator<Item = &'a Track<T>> + Clone,
    values: impl FnOnce(&mut Columns<'_>, &str, Vec<&'a T>),
) {
    out.add(&format!("{name}.changes"), tracks.clone().map(|x| x.0.len() as u32));
    out.add(&format!("{name}.tick"), tracks.clone().flat_map(|x| x.0.iter().map(|y| y.0)));
    values(
        out,
        &format!("{name}.value"),
        tracks.flat_map(|x| x.0.iter().map(|y| &y.1)).collect(),
    );
}

fn paint(out: &mut Columns<'_>, name: &str, paints: Vec<&Option<Paint>>) {
    out.add_some(&format!("{name}.kit"), paints.iter().map(|x| x.as_ref().map(|x| x.kit)));
    out.add_some(&format!("{name}.seed"), paints.iter().map(|x| x.as_ref().map(|x| x.seed)));
    out.add_some(&format!("{name}.wear"), paints.iter().map(|x| x.as_ref().map(|x| x.wear)));
}

/// Which item, one higher so that zero is none.
fn item(index: Option<usize>) -> u32 {
    index.map_or(0, |index| index as u32 + 1)
}

fn replay(replay: &Replay, out: &mut Columns<'_>) {
    let looks = replay.looks.iter().collect::<Vec<_>>();
    out.add("looks.player", looks.iter().map(|x| x.0.0));
    for side in ["T", "CT"] {
        out.add_text(
            &format!("looks.model.{side}"),
            looks.iter().map(|x| x.1.model.get(side).cloned().unwrap_or_default()),
        );
    }
    out.add_some("looks.gloves", looks.iter().map(|x| x.1.gloves));
    paint(out, "looks.glove_paint", looks.iter().map(|x| &x.1.glove_paint).collect());
    out.add_text("looks.crosshair", looks.iter().map(|x| &x.1.crosshair));
    out.add("looks.left_handed", looks.iter().map(|x| u8::from(x.1.left_handed)));
    out.add("looks.viewmodel", looks.iter().flat_map(|x| x.1.viewmodel));
    out.add("looks.color", looks.iter().map(|x| x.1.color));

    out.add("tracks.player", replay.players.keys().map(|x| x.0));
    let all = replay.players.values().collect::<Vec<&PlayerTracks>>();
    macro_rules! numbers {
        ($($name:ident),*) => {$(
            track(out, concat!("tracks.", stringify!($name)), all.iter().map(|x| &x.$name), |out, name, values| {
                out.add(name, values.into_iter().copied());
            });
        )*};
    }
    macro_rules! flags {
        ($($name:ident),*) => {$(
            track(out, concat!("tracks.", stringify!($name)), all.iter().map(|x| &x.$name), |out, name, values| {
                out.add(name, values.into_iter().map(|x| u8::from(*x)));
            });
        )*};
    }
    numbers!(armor, money, spent, equipment, flashes, zoom);
    flags!(helmet, kit, scoped, walking, airborne);
    track(out, "tracks.place", all.iter().map(|x| &x.place), |out, name, values| {
        out.add_text(name, values);
    });
    track(out, "tracks.carried", all.iter().map(|x| &x.carried), |out, name, values| {
        out.add(&format!("{name}.count"), values.iter().map(|x| x.len() as u32));
        out.add(name, values.iter().flat_map(|x| x.iter().map(|y| *y as u32)));
    });
    track(out, "tracks.held", all.iter().map(|x| &x.held), |out, name, values| {
        out.add(name, values.into_iter().map(|x| item(*x)));
    });
    track(out, "tracks.punch", all.iter().map(|x| &x.punch), |out, name, values| {
        out.add(name, values.into_iter().flatten().copied());
    });
    track(out, "tracks.push", all.iter().map(|x| &x.push), |out, name, values| {
        out.add(name, values.into_iter().flatten().copied());
    });

    items(&replay.items, out);
    grenades(replay, out);

    let fires = &replay.fires;
    out.add("fires.thrower", fires.iter().map(|x| id(x.thrower)));
    out.add("fires.from", fires.iter().map(|x| x.from));
    out.add("fires.to", fires.iter().map(|x| x.to));
    out.add("fires.flames", fires.iter().map(|x| x.flames.len() as u32));
    let flames = || fires.iter().flat_map(|x| &x.flames);
    out.add("flames.at", flames().flat_map(|x| x.at));
    out.add("flames.from", flames().map(|x| x.from));
    out.add("flames.to", flames().map(|x| x.to));

    let bombs = &replay.bombs;
    out.add("bombs.from", bombs.iter().map(|x| x.from));
    out.add("bombs.to", bombs.iter().map(|x| x.to));
    out.add("bombs.site", bombs.iter().map(|x| x.site as u8));
    out.add("bombs.at", bombs.iter().flat_map(|x| x.at));
    out.add("bombs.angles", bombs.iter().flat_map(|x| x.angles));
    out.add("bombs.seconds", bombs.iter().map(|x| x.seconds));

    let events = &replay.bomb_events;
    out.add("bomb_events.tick", events.iter().map(|x| x.tick));
    out.add("bomb_events.moment", events.iter().map(|x| match x.moment {
        BombMoment::PickedUp => 0_u8,
        BombMoment::Dropped => 1,
        BombMoment::PlantStarted => 2,
        BombMoment::Planted => 3,
        BombMoment::DefuseStarted => 4,
        BombMoment::DefuseStopped => 5,
        BombMoment::Defused => 6,
        BombMoment::Exploded => 7,
    }));
    out.add("bomb_events.player", events.iter().map(|x| id(x.player)));

    let purchases = &replay.purchases;
    out.add("purchases.tick", purchases.iter().map(|x| x.tick));
    out.add("purchases.player", purchases.iter().map(|x| id(x.player)));
    out.add_text("purchases.item", purchases.iter().map(|x| &x.item));
    out.add("purchases.cost", purchases.iter().map(|x| x.cost));
    out.add("purchases.refunded", purchases.iter().map(|x| u8::from(x.refunded)));

    let sounds = &replay.sounds;
    out.add("sounds.tick", sounds.iter().map(|x| x.tick));
    out.add("sounds.name", sounds.iter().map(|x| x.name));
    out.add("sounds.player", sounds.iter().map(|x| id(x.player)));
    out.add("sounds.at.known", sounds.iter().map(|x| u8::from(x.at.is_some())));
    out.add("sounds.at", sounds.iter().flat_map(|x| x.at.unwrap_or_default()));
}

fn items(items: &[Item], out: &mut Columns<'_>) {
    out.add("items.definition", items.iter().map(|x| x.definition));
    out.add_text("items.name", items.iter().map(|x| x.name));
    paint(out, "items.paint", items.iter().map(|x| &x.paint).collect());
    out.add_some("items.stat_trak", items.iter().map(|x| x.stat_trak));
    out.add("items.stickers", items.iter().map(|x| x.stickers.len() as u32));
    let stickers = || items.iter().flat_map(|x| &x.stickers);
    out.add("stickers.slot", stickers().map(|x| x.slot));
    out.add("stickers.place", stickers().map(|x| x.place));
    out.add("stickers.kit", stickers().map(|x| x.kit));
    out.add("stickers.wear", stickers().map(|x| x.wear));
    out.add("stickers.offset", stickers().flat_map(|x| x.offset));
    out.add("stickers.rotation", stickers().map(|x| x.rotation));
    let charms = || items.iter().map(|x| x.charm.as_ref());
    let charm = |read: fn(&Charm) -> u32| charms().map(move |x| x.map(read)).collect::<Vec<_>>();
    out.add_some("items.charm.kit", charm(|x| x.kit));
    out.add_some("items.charm.seed", charm(|x| x.seed));
    out.add_some("items.charm.sticker", charms().map(|x| x.and_then(|x| x.sticker)));
    out.add("items.charm.offset", charms().flat_map(|x| x.map_or([0.0; 3], |x| x.offset)));
    out.add_text("items.name_tag", items.iter().map(|x| &x.name_tag));
    out.add("items.first_owner", items.iter().map(|x| id(x.first_owner)));
    out.add("items.from", items.iter().map(|x| x.from));
    out.add("items.to", items.iter().map(|x| x.to));
    track(out, "items.holder", items.iter().map(|x| &x.holder), |out, name, values| {
        out.add(name, values.into_iter().map(|x| id(*x)));
    });
    track(out, "items.clip", items.iter().map(|x| &x.clip), |out, name, values| {
        out.add(name, values.into_iter().copied());
    });
    track(out, "items.reserve", items.iter().map(|x| &x.reserve), |out, name, values| {
        out.add(name, values.into_iter().copied());
    });
    track(out, "items.reloading", items.iter().map(|x| &x.reloading), |out, name, values| {
        out.add(name, values.into_iter().map(|x| u8::from(*x)));
    });
    track(out, "items.silenced", items.iter().map(|x| &x.silenced), |out, name, values| {
        out.add(name, values.into_iter().map(|x| u8::from(*x)));
    });
    track(out, "items.lying", items.iter().map(|x| &x.lying), |out, name, values| {
        out.add(name, values.into_iter().flatten().copied());
    });
}

fn grenades(replay: &Replay, out: &mut Columns<'_>) {
    let grenades = &replay.grenades;
    out.add("grenades.kind", grenades.iter().map(|x| match x.kind {
        GrenadeKind::Smoke => 0_u8,
        GrenadeKind::Flash => 1,
        GrenadeKind::He => 2,
        GrenadeKind::Molotov => 3,
        GrenadeKind::Incendiary => 4,
        GrenadeKind::Decoy => 5,
    }));
    out.add("grenades.thrower", grenades.iter().map(|x| id(x.thrower)));
    out.add("grenades.thrown", grenades.iter().map(|x| x.thrown));
    out.add("grenades.origin", grenades.iter().flat_map(|x| x.origin));
    out.add("grenades.velocity", grenades.iter().flat_map(|x| x.velocity));
    out.add("grenades.path.points", grenades.iter().map(|x| x.path.len() as u32));
    let path = || grenades.iter().flat_map(|x| &x.path);
    out.add("grenades.path.tick", path().map(|x| x.0));
    out.add("grenades.path", path().flat_map(|x| [x.1, x.2, x.3]));
    out.add("grenades.bounces", grenades.iter().map(|x| x.bounces.len() as u32));
    out.add("grenades.bounces.tick", grenades.iter().flat_map(|x| x.bounces.iter().copied()));
    out.add_some("grenades.popped", grenades.iter().map(|x| x.popped));
    out.add("grenades.position", grenades.iter().flat_map(|x| x.position));
    out.add("grenades.ended", grenades.iter().map(|x| x.ended));
    // A cloud can only be read as the text it is sent to the website as.
    out.add_text("grenades.cloud", grenades.iter().map(|x| {
        let cloud = serde_json::to_value(&x.cloud).expect("a cloud is text");
        cloud.as_str().unwrap_or_default().to_owned()
    }));
}
