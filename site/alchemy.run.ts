import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import Site, { SITE_VISITORS } from "./src/worker.ts"

/**
 * The public website, declared in one place: its files, the Worker behind /demo and the Durable
 * Object that talks to Steam. `alchemy deploy --stage <name>` makes it so, `alchemy dev` runs it here.
 */
export default Alchemy.Stack(
  "cs-stats-and-demos",
  {
    providers: Cloudflare.providers(),
    // ALCHEMY_LOCAL_STATE=1 keeps what is deployed in .alchemy instead of the Cloudflare account.
    state: process.env.ALCHEMY_LOCAL_STATE === "1" ? Alchemy.localState() : Cloudflare.state({ workerName: "omarcs-state-store" }),
  },
  Effect.gen(function* () {
    const visitors = yield* SITE_VISITORS
    const local = yield* Config.Boolean("ALCHEMY_DEV").pipe(Config.withDefault(false))

    if (visitors === "" && !local) {
      return yield* Effect.die(new Error('Set SITE_VISITORS to the id of an Access policy, or to "everyone" to make the website public.'))
    }

    const site = yield* Site

    return { url: site.url }
  }),
)
