import * as Cloudflare from "@alchemy.run/cloudflare"
import type { RuntimeContext } from "alchemy/RuntimeContext"
import { Clock, Config, Effect, RcRef, Redacted, Scope } from "effect"
import { demoAddress } from "./demo.ts"
import { readShareCode } from "./share-code.ts"
import { SteamNetwork } from "./steam/network.ts"
import { openSession } from "./steam/session.ts"

/** Matches Steam is asked for in one day, by everyone together. One account asking for more looks like a scraper. */
const A_DAY = 3000
const DAY = 86_400_000

/** A place a demo was found at, or why there is none. */
export type Found =
  | { readonly found: true; readonly demo: string; readonly playedAt: number }
  | { readonly found: false; readonly why: "bad-code" | "gone" | "busy" | "off" | "steam" }

interface Asked {
  readonly day: number
  readonly times: number
}

/**
 * The one place that talks to Steam. There is a single one, since Steam signs an account out when it
 * signs in somewhere else. It signs in when someone asks and leaves after two quiet minutes.
 */
export class MatchFinder extends Cloudflare.DurableObject<
  MatchFinder,
  {
    /** Whether there is an account to ask Steam with. */
    readonly ready: () => Effect.Effect<boolean>
    readonly find: (code: string) => Effect.Effect<Found, never, RuntimeContext>
  }
>()("MatchFinder") {}

const refreshToken = Config.Redacted("STEAM_REFRESH_TOKEN").pipe(Config.withDefault(Redacted.make("")))

export default MatchFinder.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState
    const token = yield* Effect.orDie(refreshToken)
    const network = yield* SteamNetwork

    return Effect.gen(function* () {
      const { storage } = state

      // The scope at hand ends once the object has started. The line to Steam is for as long as the object lives.
      const session = yield* RcRef.make({
        acquire: openSession(Redacted.value(token)).pipe(Effect.provideService(SteamNetwork, network)),
        idleTimeToLive: "2 minutes",
      }).pipe(Scope.provide(yield* Scope.make()))

      const roomToday = Effect.gen(function* () {
        const day = Math.floor((yield* Clock.currentTimeMillis) / DAY)
        const asked = yield* storage.get<Asked>("asked")
        const times = asked?.day === day ? asked.times : 0

        if (times >= A_DAY) return false

        yield* storage.put("asked", { day, times: times + 1 } satisfies Asked)

        return true
      })

      const ask = Effect.fn("ask")(function* (code: string) {
        const key = yield* readShareCode(code)

        const match = yield* Effect.scoped(
          Effect.gen(function* () {
            const steam = yield* RcRef.get(session)

            // A line that went quiet is not worth keeping for the next one.
            return yield* steam.findMatch(key).pipe(Effect.tapError(() => RcRef.invalidate(session)))
          }),
        )

        const demo = demoAddress(match?.demo ?? "")

        return demo === undefined || match === undefined ? undefined : { demo, playedAt: match.playedAt }
      })

      const find = Effect.fn("find")(function* (code: string) {
        const known = yield* storage.get<{ readonly demo: string; readonly playedAt: number }>(code)

        if (known !== undefined) return { found: true, ...known } satisfies Found

        if (Redacted.value(token) === "") return { found: false, why: "off" } satisfies Found

        if (!(yield* roomToday)) return { found: false, why: "busy" } satisfies Found
        const place = yield* ask(code)

        if (place === undefined) return { found: false, why: "gone" } satisfies Found

        yield* storage.put(code, place)

        return { found: true, ...place } satisfies Found
      })

      return {
        ready: () => Effect.succeed(Redacted.value(token) !== ""),
        find: (code: string) =>
          find(code).pipe(
            Effect.catchTag("BadShareCode", () => Effect.succeed({ found: false, why: "bad-code" } satisfies Found)),
            // Faults of our own too: out there they would only be known as "unexpected".
            Effect.catchCause((cause) => Effect.logError("Asking Steam failed", cause).pipe(Effect.as({ found: false, why: "steam" } satisfies Found))),
          ),
      }
    })
  }),
)
