import * as Cloudflare from "@alchemy.run/cloudflare"
import type { RuntimeContext } from "alchemy/RuntimeContext"
import { Config, Effect, Layer, Schema } from "effect"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import AgentLineLive, { AgentLine } from "./agent-line.ts"
import { LINK } from "./agent-link.ts"
import { standIn } from "./demo.ts"
import MatchFinderLive, { MatchFinder, type Found } from "./match-finder.ts"
import { answers, Hello, Messages, type Page } from "./mcp.ts"
import { shareCodeIn } from "./share-code.ts"
import { steamNetwork } from "./steam/network.ts"

/**
 * The website is files, which Cloudflare serves without waking this Worker. Two things are left for it:
 *
 * - /demo is the demo of a match share code, passed on from Valve as it comes in, because Valve's servers do not let
 *   other websites read from them.
 * - /mcp/<link> is where a visitor's agent asks for movies. The page they have open does all of it; it keeps a line
 *   open at /agent/<link>, and this only passes messages on.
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

/** The address people open, on a domain that is on Cloudflare in the same account. Without one it gets a workers.dev address. */
export const SITE_ADDRESS = Config.String("SITE_ADDRESS").pipe(Config.withDefault(""))

const PROBLEMS: Record<Extract<Found, { found: false }>["why"], { readonly status: number; readonly error: string }> = {
  "bad-code": { status: 400, error: "That share code does not belong to a match." },
  gone: { status: 404, error: "Valve no longer has this demo. They delete them after a few weeks." },
  busy: { status: 429, error: "Too many matches were asked for today. Try again tomorrow, or add the demo file." },
  off: { status: 503, error: "Share codes are not set up here. Add the demo file instead." },
  steam: { status: 502, error: "Steam is not answering. Try again in a minute, or add the demo file." },
}

/** More than any script of a movie has, in bytes. */
const LONGEST = 1_000_000

const problem = (why: keyof typeof PROBLEMS) => HttpServerResponse.jsonUnsafe({ error: PROBLEMS[why].error }, { status: PROBLEMS[why].status })

export default Cloudflare.Worker(
  "Site",
  Effect.gen(function* () {
    const visitors = yield* SITE_VISITORS
    const address = yield* SITE_ADDRESS
    // `alchemy dev` runs on this computer, which Access cannot stand in front of.
    const local = yield* Config.Boolean("ALCHEMY_DEV").pipe(Config.withDefault(false))
    const open = local || visitors === EVERYONE || visitors === ""

    return {
      main: import.meta.url,
      ...(address !== "" && !local && { domain: address, workersDev: false }),
      assets: { directory: FILES, headers: HEADERS, runWorkerFirst: ["/demo/*", "/mcp/*", "/agent/*"] },
      compatibility: { date: "2026-11-01", flags: ["global_fetch_strictly_public"] },
      observability: { enabled: true },
      access: open ? undefined : { name: "CS Stats & Demos", policies: visitors.split(",").map((policy) => policy.trim()), sessionDuration: "720h", previews: true },
    }
  }),
  Effect.gen(function* () {
    const finders = yield* MatchFinder
    const lines = yield* AgentLine
    const env = yield* Cloudflare.WorkerEnvironment
    const calls = yield* Cloudflare.RateLimit("CALLS", { namespaceId: 7302, simple: { limit: 120, period: 60 } })
    const visits = yield* Cloudflare.RateLimit("DEMOS", { namespaceId: 7301, simple: { limit: 6, period: 60 } })

    const local = yield* Config.Boolean("ALCHEMY_DEV").pipe(Config.withDefault(false))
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

    /** What CS Stats & Demos can do, which is a file of the website. */
    const hello = Effect.tryPromise(() => env.ASSETS.fetch("https://site/agent.json").then((reply: Response) => reply.text())).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Hello))),
      Effect.orDie,
    )

    const mcp = Effect.fn("mcp")(function* (link: string, origin: string) {
      const request = yield* HttpServerRequest.HttpServerRequest

      if (request.method !== "POST") {
        return HttpServerResponse.text("This address is for your agent. Add it there as an MCP server.", { status: 405, headers: { allow: "POST" } })
      }

      if (Number(request.headers["content-length"] ?? 0) > LONGEST) return HttpServerResponse.empty({ status: 413 })
      const messages = yield* request.text.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Messages))))

      const page = {
        hello,
        use: (name, given) => lines.getByName(link).ask({ name, given }),
        address: `${origin}/#/movies`,
      } satisfies Page<RuntimeContext>

      const answer = yield* answers(page, messages)

      return answer === undefined ? HttpServerResponse.empty({ status: 202 }) : HttpServerResponse.jsonUnsafe(answer)
    })

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { pathname, origin } = new URL(request.url, `${local ? "http" : "https"}://${request.headers["host"] ?? "site"}`)
        const [, what = "", link = ""] = pathname.split("/")

        if (what === "mcp" || what === "agent") {
          if (!LINK.test(link)) return HttpServerResponse.text("Not found", { status: 404 })
          // Agents of many people can share an address of their company; tabs do not.
          const { success } = yield* calls.limit({ key: what === "mcp" ? link : (request.headers["cf-connecting-ip"] ?? "nobody") })

          if (!success) return HttpServerResponse.text("Too many calls at once. Try again in a minute.", { status: 429 })

          if (what === "mcp") return yield* mcp(link, origin)

          return request.headers["upgrade"] === "websocket" ? yield* lines.getByName(link).fetch(request) : HttpServerResponse.empty({ status: 426 })
        }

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
        Effect.catchTag("SchemaError", () =>
          Effect.succeed(HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id: null, error: { code: -32_700, message: "that is not a message of the Model Context Protocol" } }, { status: 400 })),
        ),
        Effect.catchTag("BadShareCode", ({ message }) => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: message }, { status: 400 }))),
        Effect.catch((cause) => Effect.logError(cause).pipe(Effect.as(problem("steam")))),
      ),
    }
  }).pipe(Effect.provide(Layer.mergeAll(AgentLineLive, MatchFinderLive.pipe(Layer.provide(steamNetwork)), Cloudflare.Workers.RateLimitBinding))),
)
