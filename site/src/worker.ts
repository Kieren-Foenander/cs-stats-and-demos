import * as Cloudflare from "@alchemy.run/cloudflare"
import { Config, Effect, Layer } from "effect"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { standIn } from "./demo.ts"
import MatchFinderLive, { MatchFinder, type Found } from "./match-finder.ts"
import { shareCodeIn } from "./share-code.ts"
import { steamNetwork } from "./steam/network.ts"

/**
 * The website is files, which Cloudflare serves without waking this Worker. All that is left for it
 * is /demo: the demo of a match share code, passed on from Valve as it comes in, because Valve's
 * servers do not let other websites read from them.
 */

/** Where Cloudflare looks for files. `bun run build:public` in web/ makes them. */
const FILES = "../web/dist-public"

const HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
/api/art/*
  Content-Type: image/webp
  Cache-Control: public, max-age=86400
/api/radar/*
  Content-Type: application/json
  Cache-Control: public, max-age=86400
/api/icon/*
  Cache-Control: public, max-age=86400
/radar/*
  Cache-Control: public, max-age=86400
/fonts/*
  Cache-Control: public, max-age=86400
`

/**
 * Who can open the website: ids of Cloudflare Access policies with commas between, or "everyone". alchemy.run.ts does
 * not put it online without either, so it never becomes public by accident.
 */
export const SITE_VISITORS = Config.String("SITE_VISITORS").pipe(Config.withDefault(""))

export const EVERYONE = "everyone"

const PROBLEMS: Record<Extract<Found, { found: false }>["why"], { readonly status: number; readonly error: string }> = {
  "bad-code": { status: 400, error: "That share code does not belong to a match." },
  gone: { status: 404, error: "Valve no longer has this demo. They delete them after a few weeks." },
  busy: { status: 429, error: "Too many matches were asked for today. Try again tomorrow, or add the demo file." },
  off: { status: 503, error: "Share codes are not set up here. Add the demo file instead." },
  steam: { status: 502, error: "Steam is not answering. Try again in a minute, or add the demo file." },
}

const problem = (why: keyof typeof PROBLEMS) => HttpServerResponse.jsonUnsafe({ error: PROBLEMS[why].error }, { status: PROBLEMS[why].status })

export default Cloudflare.Worker(
  "Site",
  Effect.gen(function* () {
    const visitors = yield* SITE_VISITORS
    // `alchemy dev` runs on this computer, which Access cannot stand in front of.
    const local = yield* Config.Boolean("ALCHEMY_DEV").pipe(Config.withDefault(false))
    const open = local || visitors === EVERYONE || visitors === ""

    return {
      main: import.meta.url,
      assets: { directory: FILES, headers: HEADERS, runWorkerFirst: ["/demo/*"] },
      compatibility: { date: "2026-11-01", flags: ["global_fetch_strictly_public"] },
      observability: { enabled: true },
      access: open ? undefined : { name: "omarCS", policies: visitors.split(",").map((policy) => policy.trim()), sessionDuration: "720h", previews: true },
    }
  }),
  Effect.gen(function* () {
    const finders = yield* MatchFinder
    const visits = yield* Cloudflare.RateLimit("DEMOS", { namespaceId: 7301, simple: { limit: 6, period: 60 } })

    // Only ever set while trying things, see test/serve-fake-steam.ts.
    const server = yield* Config.String("DEMO_SERVER").pipe(Config.withDefault(""))

    const demo = Effect.fn("demo")(function* (pasted: string) {
      const code = yield* shareCodeIn(pasted)
      const place = yield* finders.getByName("only").find(code)

      if (!place.found) return problem(place.why)

      const reply = yield* Effect.tryPromise(() => fetch(standIn(place.demo, server)))

      if (!reply.ok || reply.body === null) return problem("gone")

      return HttpServerResponse.raw(reply.body, {
        headers: {
          "content-type": "application/x-bzip2",
          "content-length": reply.headers.get("content-length") ?? undefined,
          "x-played-at": new Date(place.playedAt * 1000).toISOString(),
          "x-name": place.demo.split("/").at(-1) ?? "",
          "cache-control": "no-store",
        },
      })
    })

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { pathname } = new URL(request.url, "https://site")

        // Whether to show the box for share codes at all.
        if (pathname === "/demo/ready") {
          const ready = yield* finders.getByName("only").ready()

          return HttpServerResponse.jsonUnsafe({ ready }, { headers: { "cache-control": "public, max-age=600" } })
        }

        if (!pathname.startsWith("/demo/") || request.method !== "GET") return HttpServerResponse.text("Not found", { status: 404 })
        const { success } = yield* visits.limit({ key: request.headers["cf-connecting-ip"] ?? "nobody" })

        if (!success) return HttpServerResponse.jsonUnsafe({ error: "That is a lot of matches at once. Try again in a minute." }, { status: 429 })

        return yield* demo(decodeURIComponent(pathname.slice("/demo/".length)))
      }).pipe(
        Effect.catchTag("BadShareCode", ({ message }) => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: message }, { status: 400 }))),
        Effect.catch((cause) => Effect.logError(cause).pipe(Effect.as(problem("steam")))),
      ),
    }
  }).pipe(Effect.provide(Layer.mergeAll(MatchFinderLive.pipe(Layer.provide(steamNetwork)), Cloudflare.Workers.RateLimitBinding))),
)
