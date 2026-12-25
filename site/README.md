# The public website

The website anybody can open, on Cloudflare. Demos are read in the visitor's own browser, and maps, players and sounds
come out of the visitor's own CS2, so almost all of it is plain files. Two things run on a server: `/demo` finds the demo of a
match share code and passes it on from Valve, and `/mcp` passes on what a visitor's agent asks of the tab they have open.

| | |
| --- | --- |
| `alchemy.run.ts` | everything there is on Cloudflare: one Worker with its files, two Durable Objects |
| `src/worker.ts` | `/demo/ready` and `/demo/<share code>`, a few a minute for each visitor, and `/mcp/<link>` for agents |
| `src/mcp.ts` | the Model Context Protocol, and what an agent is told while nobody has the page open |
| `src/agent-line.ts` | a Durable Object for each visitor who connected an agent: joins it to their tab |
| `src/match-finder.ts` | the Durable Object: asks Steam, remembers what it found, stops at a number a day |
| `src/steam/` | the little of Steam's protocol that takes |
| `../web/src/public/` | the website itself, `../crates/omarcs/src/browser.rs` is what it runs |
| `../blood/` | the parser that goes through demos there, see [docs/blood.md](../docs/blood.md) |

## Building

From the top of the repository:

```bash
cargo build --release -p omarcs --lib --target wasm32-wasip1
blood/tools/blood.sh install                               # once, it stays in ~/.cache/omarcs-blood
blood/tools/blood.sh wasm target/parser.wasm
cd web
bun tools/hosted.mjs pictures                              # small pictures out of your CS2
bun tools/hosted.mjs sample <demo> <steam id> <played at>  # the match to try it with
bun tools/build.mjs public
```

## Trying it here

```bash
cd site
bun install
bun test/serve-fake-steam.ts <a .dem.bz2 file>  # plays Steam and Valve, and prints the command for the next line
ALCHEMY_LOCAL_STATE=1 … bun run dev             # http://localhost:1337
bun run check                                   # lint, types and tests
```

## Movies and agents

Movies are made in the visitor's tab like everything else: a worker writes the scripts (`../web/src/public/writer.js`), and
a small frame draws and packs the video (`../web/src/public/studio.js`). An agent gets there through `/mcp/<link>`. The
page makes up a secret, and the link is its hash; it then keeps a WebSocket open at `/agent/<link>`, over which it shows the
secret and answers calls. Whoever has the link can use the tab, but not pose as it. Nothing that goes through is stored, and
the Durable Object sleeps between calls.

With Cloudflare Access in front of the website, agents cannot sign in and so cannot reach `/mcp`. It works with `bun run dev`
and with a public website.

## Share codes

Steam only tells signed-in accounts where a demo is, so the website needs a spare one that owns CS2 and never plays:
Steam signs it out wherever else it is used. `bun run steam` shows a code to scan with that account's Steam app and
keeps the sign-in in `.env`. Without one, the website works the same but does not offer share codes.

## Putting it online

`bun run deploy --stage <name>` does, with the Cloudflare account Alchemy is signed in to. `bun run destroy --stage <name>`
takes it down again. It wants to know who may open the website, from `SITE_VISITORS` in `.env`:

- ids of Cloudflare Access policies with commas between (`cf zero-trust access policies list`): only the people they let in,
  after signing in
- `everyone`: anybody with the address

`SITE_ADDRESS` puts it on an address of your own, such as `cs-stats-and-demos.example.com`, on a domain in the same account.
