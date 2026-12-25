import { Effect, Schema } from "effect"
import type { Heard } from "./agent-line.ts"

/**
 * The Model Context Protocol as far as this website needs it: every message is one POST with one answer. What CS Stats & Demos
 * can do is told here, so that an agent finds its tools even while nobody has the page open. Using them is up to the page.
 */

/** Versions of the protocol in which everything used here is the same. */
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05", "2025-11-25"]

const Id = Schema.Union([Schema.String, Schema.Number])

const Message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.NullOr(Id)),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
})

/** Some agents send several messages at once. */
export const Messages = Schema.Union([Message, Schema.Array(Message)])

/** What web/tools/build.mjs asks the engine to say about itself. */
export const Hello = Schema.Struct({
  hello: Schema.Struct({ protocolVersion: Schema.String, capabilities: Schema.Json, serverInfo: Schema.Json, instructions: Schema.String }),
  tools: Schema.Json,
})

const Initialize = Schema.Struct({ protocolVersion: Schema.String })
const ToolCall = Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.NullOr(Schema.Json)) })

export interface Page<R> {
  readonly hello: Effect.Effect<typeof Hello.Type, never, R>
  /** Has the open page use one of the tools. */
  readonly use: (name: string, given: Schema.Json) => Effect.Effect<Heard, never, R>
  /** Where the visitor finds the page. */
  readonly address: string
}

const problem = (text: string): Schema.Json => ({ content: [{ type: "text", text }], isError: true })

const UNHEARD = {
  nobody: (address: string) => `CS Stats & Demos is not open. It works in a tab of the user's browser: ask them to open ${address} and leave it open, then try again.`,
  late: () => "The tab with CS Stats & Demos did not answer. It may be asleep: ask the user to bring it to the front, then try again.",
}

/** The answer to one message, or nothing if it was only news. */
const answer = Effect.fn("answer")(function* <R>(page: Page<R>, { id, method, params }: typeof Message.Type) {
  if (id === undefined || id === null || method === undefined) return undefined
  const success = (result: Schema.Json): Schema.Json => ({ jsonrpc: "2.0", id, result })
  const failure = (code: number, message: string): Schema.Json => ({ jsonrpc: "2.0", id, error: { code, message } })

  if (method === "initialize") {
    const { hello } = yield* page.hello
    const wanted = yield* Schema.decodeUnknownEffect(Initialize)(params).pipe(Effect.orElseSucceed(() => hello))

    return success({ ...hello, protocolVersion: VERSIONS.includes(wanted.protocolVersion) ? wanted.protocolVersion : hello.protocolVersion })
  }

  if (method === "ping") return success({})

  if (method === "tools/list") return success({ tools: (yield* page.hello).tools })

  if (method !== "tools/call") return failure(-32_601, `there is no method ${method}`)

  return yield* Schema.decodeUnknownEffect(ToolCall)(params).pipe(
    Effect.flatMap((call) => page.use(call.name, call.arguments ?? {})),
    Effect.map((heard) => success(heard.heard ? heard.result : problem(UNHEARD[heard.why](page.address)))),
    Effect.catchTag("SchemaError", () => Effect.succeed(failure(-32_602, "tools/call wants a name and arguments"))),
  )
})

/** Answers to everything in the body of a request, or nothing if none of it wants one. */
export const answers = Effect.fn("answers")(function* <R>(page: Page<R>, messages: typeof Messages.Type) {
  if ("jsonrpc" in messages) return yield* answer(page, messages)
  const all = yield* Effect.forEach(messages, (message) => answer(page, message), { concurrency: "unbounded" })
  const wanted = all.filter((one) => one !== undefined)

  return wanted.length > 0 ? wanted : undefined
})
