# omarCS

omarCS is a local-first Counter-Strike 2 match dashboard for the Omarchy
shell. Plugin id: `omarcs.stats`. License: MIT.

It imports CS2 `.dem` files, calculates personal Match Reports with its
Rust executable, stores a small local history, and shows the latest
result and recent trends in the bar. All demos and derived data stay on
this computer.

![omarCS match stats](preview.png)

![omarCS spray control](docs/spray-control.png)

## Install

```bash
omarchy plugin add https://github.com/Kieren-Foenander/omarCS.git --enable
```

`omarchy plugin add` only clones and validates the repository. It does
not run plugin code or install hooks. Enabling the widget is the
consent to finish setup.

On first open, the widget:

- downloads the versioned static `omarcs` executable and verifies it against
  the SHA-256 checksum committed in the same plugin snapshot before installing
  it atomically
- downloads the SHA-256-pinned map geometry helper into `~/.local/share/omarcs/`
- scans the usual demo folders without connecting to Steam or starting a fetcher
- removes the obsolete Python environment and `omarcs-native` executable during local setup
- removes the obsolete Cargo `target/` directory from an installed plugin clone
  after the standalone executable is available

Python and uv are not required. Rust/cargo is only needed as a fallback if the
release asset is unavailable, on an unsupported CPU architecture, or when a
developer explicitly requests a source build.

No sudo or pkexec is required. Place the widget with:

```bash
omarchy bar move omarcs.stats --section right
```

## Remove

```bash
omarchy plugin update omarcs.stats
omarchy plugin remove omarcs.stats
```

Removing the plugin unloads the dashboard. To stop automatic match
fetching as well:

```bash
systemctl --user disable --now omarcs-autofetch.service
rm ~/.config/systemd/user/omarcs-autofetch.service
```

Optional leftovers, only if you want them gone too:

- `~/.config/omarcs/config.toml` — optional user settings; omarCS never
  creates this file
- `gamestate_integration_omarcs.cfg` in the local CS2 `cfg` directory
- `~/.local/state/omarcs/` — Match Report history and the Steam sign-in
- `~/.local/share/omarcs/` — demos, helper tools, and the Rust executable

## What enabling writes

omarCS does not edit `~/.config/omarchy/shell.json`. Omarchy's own
`plugin enable` / `plugin remove` commands own bar placement.

Only when you explicitly run `omarcs setup-auto`, omarCS may
replace these files after copying a timestamped backup into
`~/.local/state/omarcs/backups/`:

- `~/.config/systemd/user/omarcs-autofetch.service`
- `gamestate_integration_omarcs.cfg` in the local CS2 `cfg` directory

It never overwrites `~/.config/omarcs/config.toml`. Create that file
yourself if you want to pin a Steam account or change import paths.

## Usage

Click the bar pill to open the popup. Use **Older** / **Newer**, click a
recent-match row, or press Left/Right (`H`/`L`) to browse the five most
recent games. Press `R`, click **Refresh demos**, or middle-click the bar
pill to check Steam once, download new Valve demos, and analyse them. The
Steam helper exits before downloads and analysis begin. Startup and timed
scans only inspect local files; they never check Steam.

A `.dem` file in `~/Downloads`, `~/.local/share/omarcs/demos`, or the
local CS2 folder is found by the five-minute scan, or immediately with
**Refresh demos**. Import one file from a terminal with:

```bash
omarcs import ~/Downloads/match.dem
```

omarCS detects the most recently used local Steam account. If the demo
belongs to another account, select it by SteamID64 or exact in-demo name:

```bash
omarcs import ~/Downloads/match.dem --player 76561198000000000
omarcs import ~/Downloads/match.dem --player "Player name"
```

## Features

- Result and round score
- K/D/A, ADR, KAST, rating and headshot percentage
- Opening duels, trade kills and traded deaths
- Utility damage and flash impact
- Deterministic coaching notes
- Browsable five-match popup and ten-match averages
- Optional automatic retrieval and parsing of new Valve Premier/Competitive demos
- Map-aware crosshair correction, first-shot time, time-to-damage,
  spotted accuracy, and proper counter-strafing
- Interactive AK-47, Galil, M4A4, and M4A1-S spray-control targets with
  numbered bullets, consistency halos, confidence, and coaching

Aim mechanics use collision geometry from the locally installed CS2 map
to reconstruct when an enemy enters your field of view. Crosshair
placement is the median view-angle correction from first visibility to
first damage. Time-to-damage excludes engagements lasting one second or
longer; counter-strafing counts uncrouched rifle shots below 34% of that
weapon's maximum movement speed. Static geometry cannot perfectly model
smoke edges or moving props, so trends across several matches are more
meaningful than a single duel.

Spray control groups bursts of at least five bullets that begin while
settled and have a plausible visible target. Each recorded shot ray is
projected onto the enemy's head plane at that tick. The dashboard shows
the median position for each bullet number across the latest ten
matches; the halo is the middle 50% of those positions. Spray transfers
are target-relative at every shot, while wall spam and shots without a
visible enemy are excluded. Low sample counts are labelled rather than
presented as reliable coaching.

## In the browser

`omarcs serve` opens your matches as a website at <http://localhost:31983>. CS2 and
Steam do not need to be running.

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
defuse kits, the different knife swings, and inspecting. Shotguns show one pellet.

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

## Automatic matches

omarCS can find your matches in two ways: on Steam's website, which is the
reliable one, or through the Steam app running on this computer.

### Sign in to Steam's website

Open <http://localhost:31983/#/steam> and choose **Sign in with your phone**, or
run `omarcs steam login`. Scan the code with the Steam app on your phone and
approve it there. omarCS never sees your password. Then choose **Get new
matches**, or run `omarcs steam fetch`.

omarCS then reads your own match history (Premier, Competitive, Wingman and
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

If Steam changes its page, omarCS says so and keeps a copy of the page in
`~/.local/state/omarcs/steam/unreadable-page.html` for finding out what changed.

### Through the Steam app

Without a sign-in, omarCS asks the Steam app on this computer.
Background Steam discovery is opt-in.
**Refresh demos** performs one Steam check on demand, downloads new Valve
demos, and analyses them. It can briefly affect your in-game status during
the check; it does not leave a Steam session or polling loop running.
If Steam cannot supply the demo yet, click again later. Local demos are
still scanned if the Steam check fails.

The equivalent terminal command is `omarcs refresh --steam`;
`omarcs refresh` only scans local files.

To explicitly enable automatic discovery, run:

```bash
omarcs setup-auto
omarcs auto-status --pretty
```

With automatic discovery enabled, CS2's Game State Integration schedules a replay check 30 seconds after
the match ends. It checks every 30 seconds for up to ten minutes, then
returns to a 15-minute idle check. When signed in to Steam's website it looks
three minutes after the match instead, then every ten minutes. Existing matches are recorded as a
baseline during setup, so they are not downloaded again.

Downloads, decompression, and parsing pause or stop whenever CS2 reports
warmup, live play, or intermission. The user service uses idle I/O
scheduling, a nice value of 10, and low systemd CPU/I/O weights. Partial
downloads resume later. The Steam app only lists the latest eight
Premier/Competitive replays, the website several weeks; FACEIT is not yet
automatic.

Automatic downloads accept only exact `http://replay<number>.valve.net/730/`
or `https://replay<number>.valve.net/730/` Demo URLs and reject redirects
outside those origin patterns. Valve currently publishes replay URLs over
HTTP, so Demo contents are treated as untrusted input. Compressed and
expanded sizes are bounded; bzip2 verifies its stream checksum during
decompression, and omarCS verifies the CS2 demo header before invoking the
parser. The complete delta from the pinned parser source is documented in
[`vendor/demoparser/VENDORED.md`](vendor/demoparser/VENDORED.md).

## Optional configuration

Create `~/.config/omarcs/config.toml` only if you want to override
defaults:

```toml
[player]
steam_id = "76561198000000000"

[import]
paths = ["~/Downloads", "~/.local/share/omarcs/demos"]

[history]
keep_recent = 20
```

Match history is stored in `~/.local/state/omarcs/omarcs.db`; the shell
watches `summary.json` in the same directory.

## Current limitation

Without a sign-in on Steam's website, matches come through the Steam app, and
Steam permits only one active CS2 Game Coordinator session. If the
helper cannot query while CS2 still owns that session, omarCS keeps
retrying during the post-match window and again when the game closes.
FACEIT demos currently require manual download or privileged FACEIT
Downloads API access.

## Dependencies

The normal x86-64 installation uses a static Rust executable from the release
pinned in `omarcs-release`. Its expected digest is pinned separately in
`omarcs-release.sha256`, so replacing both mutable release assets cannot change
the executable accepted by a reviewed plugin commit. The launcher uses the
standard Omarchy tools `curl`, `sha256sum`, `tar`, `install`, and `flock`; there
is no Python runtime, virtual environment, Rust toolchain, or Cargo build cache
to install.

If the release cannot be downloaded, the launcher can use an existing Cargo
installation to build the checked-out source in a temporary cache directory.
That directory is removed after installation. Set `OMARCS_BUILD_FROM_SOURCE=1`
to deliberately exercise this path.

Local setup downloads Source2Viewer; the first Steam refresh (or optional
`setup-auto`) also downloads boiler-writter. These SHA-256-pinned GitHub release zips go into
`~/.local/share/omarcs/` (not piped to a shell):

| Archive | License | Use |
|---------|---------|-----|
| [boiler-writter](https://github.com/akiver/boiler-writter) 1.7.0 | MIT | Valve match discovery |
| [Source2Viewer-CLI](https://github.com/ValveResourceFormat/ValveResourceFormat) 21.2 | MIT | CS2 map geometry |

The boiler-writter archive includes Valve's `libsteam_api.so`
redistributable. Helpers stay on this computer and are not re-downloaded
when the checksums already match.

Vendored in this repository:

| Project | License | Use |
|---------|---------|-----|
| [LaihoE/demoparser](https://github.com/LaihoE/demoparser) at `57f24c76776ac176e893833f3a5b4aad718a8196` | MIT | Demo parser (`vendor/demoparser`) |
| [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat) | MIT | Surface shading, ported to WebGL (`web/src/cs2` and `web/tools/sight.mjs`) |

The public website also brings [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0),
unchanged, to write video files in the browser, with its AAC encoder built from
[FFmpeg](https://ffmpeg.org) (LGPL-2.1-or-later).

## License

omarCS is MIT licensed. See [LICENSE](LICENSE). The same license covers
the vendored demoparser sources (`vendor/demoparser/LICENSE`) and the
optional MIT helper archives listed above. Weston retains its bundled upstream
copyright and licence files; the CSDM licence is saved beside its library.

This plugin runs unsandboxed inside `omarchy-shell` with your user
permissions. Marketplace listing approval is not a security review.

## Frag movies

omarCS can film your highlights as a montage: every kill through your eyes and on the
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
claude mcp add --scope user omarcs -- /path/to/omarcs mcp
```

Other agents take the same command in their settings:

```json
{ "mcpServers": { "omarcs": { "command": "/path/to/omarcs", "args": ["mcp"] } } }
```

Then ask for what you want: *"Make a five minute montage of my best highlights"*, or
*"Make a frag movie of my ace on Cache, slow the last kill down and put it on this song:
/home/me/Music/track.mp3"*. The agent can only read matches and write movies; it cannot
delete anything or use your Steam sign-in.

Music kits belong to their artists. Music from the game in a movie you upload can be
claimed or muted.

## Highlights

Open **HIGHLIGHTS** in the plugin. Analysed demos produce aces, 3K/4K rounds,
quick double kills (within five seconds), AWP double kills (within fifteen seconds),
and AWP flick candidates. Overlapping
moments merge into one clip, with three seconds of lead-in and four seconds after
the action, bounded by the round and two seconds after the player's death.
The demo playback timeline is hidden in rendered clips. Flick candidates require
an AWP kill, a recent shot and at least eight degrees of view adjustment within
roughly 190 ms; they still need visual review.

Choose **RENDER CLIP**, or **RENDER TOP 5** for the highest-scoring candidates in
the selected match. **CANCEL BATCH** stops the private recording session and
discards its disposable settings. **PLAY CLIP** opens a finished video; **CLIPS FOLDER** opens the saved
files for copying, sharing or deleting. The Highlights tab browses reports with
highlight analysis, including matches older than the five shown in Stats.

Rendering starts only from an explicit action. Close your normal CS2 session.
Steam must have a cached login with offline mode available; you do not need to
sign out of your desktop Steam client. Each recording uses a separate offline
Steam process and CS2 inside a bubblewrap sandbox with no network access.
Your real settings and Steam session are not used for saving recording settings.
CS2 runs on a private headless display and hardware-free audio server; the video
is encoded at 720p/30 FPS without setting your gameplay FPS cap.
The worker uses a four-core CPU quota, 12 GiB memory ceiling, no swap, a time limit
and a two-GiB free-disk reserve. It renders one clip at a time and removes raw
frames afterward. The user confirmed a four-clip batch, including a 42-second clip, stayed
responsive and quiet on the development desktop. Other hardware still needs testing.

On first use, **SET UP VIDEO TOOLS** installs hash-verified Weston 15.0.1 and
CS Demo Manager's playback library into `~/.local/share/omarcs/video/`. This does
not start the game or install system packages. Required host tools: Python 3,
`curl`, `tar` with zstd, FFmpeg/ffprobe, Xwayland, PipeWire, pipewire-pulse,
WirePlumber with the `policy` profile, pactl, bubblewrap with overlay support,
and a systemd user session.
The current renderer supports x86_64 Linux and 64 Hz CS2 demos, with Steam and
CS2 installed under your home directory. Offline login uses Steam’s cached credentials.

The CSDM library changes the private copy of the game's search path and requires
`-insecure`. Settings, game-loading changes and Steam writes stay in a disposable
filesystem overlay. The original settings are never restored from a backup;
cleanup deletes only the overlay. Network, process and IPC namespaces, private
shared memory, and a hidden Steam command pipe isolate the recording session
from your desktop client. Existing CSDM installations are refused. Player
selection currently uses a unique, verified demo roster name; ambiguous or
unsupported names are refused. The library may need updating after CS2 updates.
See [the implementation and validation notes](docs/highlights.md).

New downloaded demos are retained after analysis. Older reports are reanalysed
when their original demos are found by a local scan; previously deleted demos
must be downloaded or imported again. Retained demos are not automatically
pruned; you can remove ones you no longer want to render.

Clips and job state live under `~/.local/state/omarcs/highlights/`. An interrupted
batch never resumes automatically. Starting a new batch stops an interrupted
job's owned service and discards its private overlay before starting the requested
clips. Legacy recovery records from the previous renderer are refused for manual
review, so they cannot overwrite current settings. Do not start a normal game
during rendering.

CLI equivalents:

```bash
./omarcs-plugin highlights-setup
./omarcs-plugin highlights-status
./omarcs-plugin highlights-render MATCH_ID HIGHLIGHT_ID
./omarcs-plugin highlights-render MATCH_ID  # top five
./omarcs-plugin highlights-cancel
./omarcs-plugin highlights-folder
```

## Local development

One Rust executable owns scanning, storage, the Dashboard Summary, automatic
Demo intake, and Match Report calculation:

```bash
omarchy plugin validate .
cargo test -p omarcs
python3 -m unittest discover -s video -p 'test_*.py'
cargo build --release -p omarcs
target/release/omarcs probe ~/Downloads/match.dem --pretty
target/release/omarcs facts ~/Downloads/match.dem --pretty
target/release/omarcs stats ~/Downloads/match.dem "Player name" --pretty
target/release/omarcs mechanics ~/Downloads/match.dem "Player name" --pretty
target/release/omarcs sprays ~/Downloads/match.dem "Player name" --pretty
target/release/omarcs insights ~/Downloads/match.dem "Player name" --pretty
target/release/omarcs report ~/Downloads/match.dem "Player name" --pretty
target/release/omarcs coach ~/Downloads/match.dem "Player name" --pretty
(cd web && bun test)
```

To try signing in and fetching without an account, build with
`--features fake-steam` and see [`tests/fake_steam.py`](tests/fake_steam.py).

To test the plugin launcher against local source instead of its pinned release:

```bash
OMARCS_BUILD_FROM_SOURCE=1 ./omarcs-plugin --help
```

## Releasing

Keep the package version in `crates/omarcs/Cargo.toml` and the `v`-prefixed
version in `omarcs-release` in sync. Commit the complete release, tag that exact
commit with the same value (for example `v0.1.0`), then push the tag.

The release workflow tests the workspace, builds a static
`x86_64-unknown-linux-musl` executable, packages it with a checksum, creates a
build-provenance attestation, and publishes both files to the GitHub Release.
This repository has GitHub release immutability enabled, so the published tag
and assets cannot subsequently be replaced. If a plugin update briefly reaches
a user before its release workflow finishes, the Cargo fallback builds the
same checked-out source.
