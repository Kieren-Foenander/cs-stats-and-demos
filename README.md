# CS Stats & Demos

**<https://cs-stats-and-demos.kierenfoenander.dev>**

Watch your Counter-Strike 2 demos in 3D, find out what costs you rounds, and film your best
moments, or let your AI agent film them. It runs on your own computer, and there is a website
where everything happens in the browser: demos, maps and videos never leave it.

It works from Demo files and your own copy of CS2, where the maps, players, guns and sounds come
from. The game itself does not run.

There are three ways to use it:

- **The website**: add your demos, choose your CS2 folder, watch and make movies. Nothing to
  install and nobody to sign in to. See [`site/`](site/README.md) for how it is made.
- **On your computer**: `omarcs serve`, the same with your whole match history in it.
- **In the bar of Omarchy**: the [omarCS](https://github.com/Kieren-Foenander/omarCS) plugin shows
  your last matches and uses the program made here, which is why the command is called `omarcs`.

## What you get

- **Replay**: any round of a match in 3D, through anyone's eyes, from behind them or
  flying freely, with the radar, kill feed, money and equipment. You hear the
  round too, with CS2's own sounds: from the eyes you look through, or from the camera. Smokes have the shape
  the Demo recorded; fires, explosions, muzzle flashes, bullet holes and blood play the
  game's own effects. The dead fall as loose bodies, with the weights and joints CS2 gives
  them and the push the Demo recorded.
- **Duels**: click any bullet you fired to zoom in on where it went and read why: your
  aim was on or off, spread helped or hurt, or something was in the way.
- **Match page**: a scoreboard for all ten players, each round's chance to win as it
  went up and down, and why you died each time.
- **Coach**: what costs you the most rounds over all your matches, with drills, plus
  deaths, fights, grenades you repeat, money, maps with heatmaps, and progress over
  time. Nearly every number opens the rounds behind it.

Everything is drawn from CS2's own files: maps with the lighting baked into them,
agents, gloves, knives, weapon finishes with their stickers and charms, and each
player's own viewmodel and crosshair. Not shown are flying debris, shell casings,
the defuse kit on a belt, the different knife swings, and inspecting. Shotguns show one pellet.

## On your computer

It needs [Bun](https://bun.sh), an installed copy of CS2 and a browser with hardware
acceleration. From a source checkout:

```bash
cargo build --release -p omarcs
(cd web && bun install && bun run build)
target/release/omarcs serve
```

The first replay on each map takes one to four minutes while its shapes are
exported into `~/.local/share/omarcs/web/`, 100 to 600 MB per map. Textures are not
copied, the site reads them from CS2. To export ahead of time, run
`bun run assets de_inferno` in `web/`; after CS2 updates, a map is exported again
the next time you open it.
The server only accepts connections from this computer, and only its own pages can
sign in to Steam or start a download.

Keys in a replay: Space plays and pauses, Left/Right skips five seconds, Up/Down goes
to the previous or next kill, `,` and `.` step one tick, `[` and `]` change round, `1`
to `0` pick a player, `V` looks from behind, `C` goes to the next camera. WASD, `Q` and `E` fly freely (Shift for
faster, Alt for slower, the wheel sets the speed; click the picture to catch the mouse).
`F` fills the screen, `M` turns the sound off and on, `R` enlarges the radar, `N` changes whose names show, `H` hides
everything but the picture and `?` lists the keys. Keys in a duel: Left/Right moves
between bullets and `1` to `3` change camera. Escape goes back.

The coach reads every Demo that is still on disk once, a few seconds each, and keeps
what it found. How much a habit costs is a pattern in your own matches, not proof of
a cause.

Bullet paths come from the random seed stored in the Demo and match the
directions the game records for confirmed hits to within a few hundredths of a
degree. The body they are compared with is approximate: Demos do not store
running or leaning poses, so a bullet that passes within about 8 cm of someone
can be called wrong. Shotguns are not traced. The same data is available as JSON
with `omarcs duels DEMO PLAYER --pretty`; add `--calibrate` to check the
model against the hits a Demo confirms.

## Your matches

`omarcs import match.dem` adds a Demo, and `omarcs refresh` looks in `~/Downloads`,
`~/.local/share/omarcs/demos` and the CS2 folder. If the Demo belongs to another account than the
Steam account last used here, add `--player` with a SteamID64 or the exact name in the Demo.

### Sign in to Steam's website

Open <http://localhost:31983/#/steam> and choose **Sign in with your phone**, or
run `omarcs steam login`. Scan the code with the Steam app on your phone and
approve it there. Your password is never asked for here. Then choose **Get new
matches**, or run `omarcs steam fetch`.

It then reads your own match history (Premier, Competitive, Wingman and
Scrimmage) at <https://steamcommunity.com/my/gcpd/730>, which lists the Demos of
the last few weeks. Steam and CS2 do not need to be running. The first time gets
everything Steam still has, about 250 MB per match once unpacked. Downloads stop
when less than 10 GB is free.

Once signed in, **Refresh demos** and automatic matches use the website first and
only turn to the Steam app if that fails. In the background it is read at most
once every ten minutes, and never while a match is being played.

The sign-in is kept in `~/.local/state/omarcs/steam/session.json`, which only your
user can read. It is only ever sent to `login.steampowered.com` and
`steamcommunity.com`, over HTTPS. Treat the file like a password: whoever has it
can use Steam's website as you. It lasts about 200 days.

To remove it, choose **Sign out** or run `omarcs steam logout`, which deletes the
file and the match list. To end it on Steam's side as well, remove omarCS from the
authorized devices in the Steam app. `omarcs steam status` tells whether you are
signed in and how the last check went.

If Steam changes its page, you are told so and keeps a copy of the page in
`~/.local/state/omarcs/steam/unreadable-page.html` for finding out what changed.

`omarcs refresh --steam` and `omarcs setup-auto` look for new matches through the Steam app
instead, see the [omarCS](https://github.com/Kieren-Foenander/omarCS#automatic-matches) plugin.

## Frag movies

It can film your highlights as a montage: every kill through your eyes and on the
beat, quick shots from outside in between, and music from start to end. If you had to
wait for the last one, it cuts between you and whoever is coming while the time runs
out, painted on the walls of the map around you. It is filmed from the Demo with the
same pictures as the replays, so CS2 does not run and your Steam session is not touched.

On the website, choose **Make movie** on a highlight. Or on the command line:

```bash
omarcs movie highlights --map cache        # what there is to film
omarcs movie new MATCH [HIGHLIGHT…]        # writes a movie, a list of shots
omarcs movie montage MATCH/HIGHLIGHT …      # writes a montage from any number of matches
omarcs movie look MOVIE                    # one picture with stills of every shot
omarcs movie render MOVIE [--draft]        # makes the video
```

Videos are 1920×1080 at 60 frames a second and end up in `~/Videos/omarCS/`. It needs
Chromium or Chrome with hardware acceleration, FFmpeg, and the website built as above.

### Let your AI agent make them

`omarcs mcp` is an [MCP](https://modelcontextprotocol.io) server. With it, an agent can
look through your matches for highlights, write a movie, look at stills of it, change
shots and cameras, and film it. For Claude Code:

```bash
claude mcp add --scope user cs-stats-and-demos -- /path/to/omarcs mcp
```

Other agents take the same command in their settings:

```json
{ "mcpServers": { "cs-stats-and-demos": { "command": "/path/to/omarcs", "args": ["mcp"] } } }
```

Then ask for what you want: *"Make a five minute montage of my best highlights"*, or
*"Make a frag movie of my ace on Cache, slow the last kill down and put it on this song:
/home/me/Music/track.mp3"*. The agent can only read matches and write movies; it cannot
delete anything or use your Steam sign-in.

On the website you can add songs of your own on the Movies page; they stay in your browser like
everything else. Without any, the agent picks from the music in the game.

Music kits belong to their artists. Music from the game in a movie you upload can be
claimed or muted.

## What is where

| | |
| --- | --- |
| `crates/omarcs` | the program: reads Demos, works out statistics, coaching and highlights, writes movies, serves the website on your computer. Also built for the browser |
| `web` | the pages, the 3D view and the filming, for both |
| `web/src/public` | what only the public website has |
| `site` | the public website on Cloudflare |
| `blood` | a much faster Demo parser written in Blood, which the public website uses, see [docs/blood.md](docs/blood.md) |
| `blood-compare` | checks that both parsers say the same |
| `vendor/demoparser` | the Demo parser of the program |

[CONTEXT.md](CONTEXT.md) explains the words used in the code.

## Development

```bash
cargo test -p omarcs
cargo build --release -p omarcs
(cd web && bun install && bun test && bun run build)
(cd site && bun install && bun run check)
target/release/omarcs --help
```

To try signing in and fetching without an account, build with `--features fake-steam` and see
[`tests/fake_steam.py`](tests/fake_steam.py). How fast it has to be, and what may not change, is in
[docs/performance.md](docs/performance.md).

### Releasing

Set the version in `crates/omarcs/Cargo.toml`, commit, and push a tag with the same version, such as
`v0.2.0`. The release workflow tests the workspace and publishes a static `x86_64-unknown-linux-musl`
executable with its checksum and a build-provenance attestation. omarCS only accepts the one release
whose checksum it names, so it needs a commit of its own to use a new one.

## Made with

| Project | License | Use |
|---------|---------|-----|
| [LaihoE/demoparser](https://github.com/LaihoE/demoparser) at `57f24c76776ac176e893833f3a5b4aad718a8196` | MIT | Demo parser, changed, in `vendor/demoparser` ([what changed](vendor/demoparser/VENDORED.md)) |
| [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat) | MIT | Surface shading, ported to WebGL in `web/src/cs2` and `web/tools/sight.mjs` |
| [Source2Viewer-CLI](https://github.com/ValveResourceFormat/ValveResourceFormat) 21.2 | MIT | Map shapes, downloaded on first use and checked against its SHA-256 |
| [boiler-writter](https://github.com/akiver/boiler-writter) 1.7.0 | MIT | Finding matches through the Steam app, downloaded only when used and checked the same way. Includes Valve's `libsteam_api.so` |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) | MPL-2.0 | Writing video files in the browser, unchanged, with its AAC encoder built from [FFmpeg](https://ffmpeg.org) (LGPL-2.1-or-later) |

## License

MIT, see [LICENSE](LICENSE). The same license covers the vendored demoparser sources
(`vendor/demoparser/LICENSE`).

Not affiliated with Valve. Counter-Strike and its maps, models and sounds belong to Valve.
