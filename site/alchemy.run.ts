import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import Site from "./src/worker.ts"

/**
 * The public website, declared in one place: its files, the Worker behind /demo and the Durable
 * Object that talks to Steam. `alchemy deploy --stage <name>` makes it so, `alchemy dev` runs it here.
 */
export default Alchemy.Stack(
  "omarCS",
  {
    providers: Cloudflare.providers(),
    // ALCHEMY_LOCAL_STATE=1 keeps what is deployed in .alchemy instead of the Cloudflare account.
    state: process.env.ALCHEMY_LOCAL_STATE === "1" ? Alchemy.localState() : Cloudflare.state({ workerName: "omarcs-state-store" }),
  },
  Effect.gen(function* () {
    const site = yield* Site

    return { url: site.url }
  }),
)
