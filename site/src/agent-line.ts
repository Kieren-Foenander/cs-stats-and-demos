import * as Cloudflare from "@alchemy.run/cloudflare"
import type { RuntimeContext } from "alchemy/RuntimeContext"
import { Deferred, Effect, Option, Schema } from "effect"
import { linkOf } from "./agent-link.ts"

/** Agents give up after a minute. The page itself answers sooner than this, if only to say that it is still busy. */
const PATIENCE = "55 seconds"

/** What the page sends: first the secret its link was made from, then answers. */
const FromPage = Schema.fromJsonString(Schema.Union([Schema.Struct({ secret: Schema.String }), Schema.Struct({ id: Schema.String, result: Schema.Json })]))

/** What an agent wants the page to do. */
export interface Call {
  readonly name: string
  readonly given: Schema.Json
}

export type Heard = { readonly heard: true; readonly result: Schema.Json } | { readonly heard: false; readonly why: "nobody" | "late" }

const NOBODY = { heard: false, why: "nobody" } satisfies Heard
const LATE = { heard: false, why: "late" } satisfies Heard

/** Marks the line of a page that has shown its secret. It stays with the line while this object sleeps. */
const KNOWN = "known"

/**
 * Joins one visitor's agent to the tab where they have CS Stats & Demos open. Nothing of what goes through is kept, and between
 * calls the object sleeps while the line stays open, which costs next to nothing.
 */
export class AgentLine extends Cloudflare.DurableObject<
  AgentLine,
  {
    readonly ask: (call: Call) => Effect.Effect<Heard, never, RuntimeContext>
  }
>()("AgentLine") {}

export default AgentLine.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState

    return Effect.gen(function* () {
      // Answered without waking up, so a page can tell whether its line still works.
      yield* state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))
      const waiting = new Map<string, Deferred.Deferred<Heard>>()

      const pages = state.getWebSockets().pipe(Effect.map((lines) => lines.filter((line) => line.deserializeAttachment<string>() === KNOWN)))

      const ask = Effect.fn("ask")(function* ({ name, given }: Call) {
        const page = (yield* pages).at(-1)

        if (page === undefined) return NOBODY
        const id = crypto.randomUUID()
        const answer = yield* Deferred.make<Heard>()
        waiting.set(id, answer)

        yield* page.send(JSON.stringify({ id, name, given }))

        return yield* Deferred.await(answer).pipe(
          Effect.timeoutOption(PATIENCE),
          Effect.map(Option.getOrElse(() => LATE)),
          Effect.ensuring(Effect.sync(() => waiting.delete(id))),
        )
      })

      const introduce = Effect.fn("introduce")(function* (line: Cloudflare.WebSocket, secret: string) {
        if ((yield* linkOf(secret)) !== state.id.name) return yield* line.close(4001, "wrong secret")

        // The newest tab is the one the visitor looks at.
        for (const other of yield* pages) yield* other.close(4000, "open in another tab")
        line.serializeAttachment(KNOWN)

        yield* line.send(JSON.stringify({ welcome: true }))
      })

      return {
        ask,
        fetch: Effect.gen(function* () {
          const [response] = yield* Cloudflare.upgrade()

          return response
        }),
        webSocketMessage: Effect.fn("webSocketMessage")(
          function* (line: Cloudflare.WebSocket, message: string | ArrayBuffer) {
            const news = yield* Schema.decodeUnknownEffect(FromPage)(message)

            if ("secret" in news) return yield* introduce(line, news.secret)

            if (line.deserializeAttachment<string>() !== KNOWN) return yield* line.close(4001, "wrong secret")
            const answer = waiting.get(news.id)

            if (answer !== undefined) yield* Deferred.succeed(answer, { heard: true, result: news.result })
          },
          (work, line) => work.pipe(Effect.catch(() => line.close(1008, "not understood"))),
        ),
        webSocketClose: Effect.fn("webSocketClose")(function* () {
          if ((yield* pages).length > 0) return

          for (const answer of waiting.values()) yield* Deferred.succeed(answer, NOBODY)
        }),
      }
    })
  }),
)
