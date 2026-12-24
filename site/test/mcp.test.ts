import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import type { Heard } from "../src/agent-line.ts"
import { LINK, linkOf } from "../src/agent-link.ts"
import { answers, Messages } from "../src/mcp.ts"

const TOOLS = [{ name: "list_matches" }]
const HELLO = { hello: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "omarcs" }, instructions: "Make movies." }, tools: TOOLS }

/** What an agent gets back while the page answers `heard` to everything. */
const tell = (body: string, heard: Heard = { heard: true, result: { content: [] } }) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Messages))(body).pipe(
    Effect.flatMap((messages) => answers({ hello: Effect.succeed(HELLO), use: () => Effect.succeed(heard), address: "https://here/#/movies" }, messages)),
    Effect.runPromise,
  )

const message = (method: string, params: Schema.Json = {}, id: number | undefined = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params })

describe("talking to an agent", () => {
  it("introduces itself in the version the agent speaks, or one of its own", async () => {
    expect(await tell(message("initialize", { protocolVersion: "2025-03-26" }))).toEqual({ jsonrpc: "2.0", id: 1, result: { ...HELLO.hello, protocolVersion: "2025-03-26" } })
    expect(await tell(message("initialize", { protocolVersion: "1999-01-01" }))).toMatchObject({ result: { protocolVersion: "2025-06-18" } })
    expect(await tell(message("initialize"))).toMatchObject({ result: { protocolVersion: "2025-06-18" } })
  })

  it("lists its tools without the page", async () => {
    expect(await tell(message("tools/list"), { heard: false, why: "nobody" })).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: TOOLS } })
  })

  it("passes on what the page answers", async () => {
    const result = { content: [{ type: "text", text: "{}" }] }
    expect(await tell(message("tools/call", { name: "list_matches", arguments: null }), { heard: true, result })).toEqual({ jsonrpc: "2.0", id: 1, result })
  })

  it("tells the agent what to ask its user for when nobody has the page open", async () => {
    const closed = await tell(message("tools/call", { name: "list_matches" }), { heard: false, why: "nobody" })
    expect(closed).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining("https://here/#/movies") }] } })
    expect(await tell(message("tools/call", { name: "list_matches" }), { heard: false, why: "late" })).toMatchObject({ result: { isError: true } })
  })

  it("does not answer news, and answers several messages together", async () => {
    expect(await tell(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toBeUndefined()
    expect(await tell(`[${message("ping")},${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled" })}]`)).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }])
  })

  it("says what it does not know", async () => {
    expect(await tell(message("resources/list"))).toMatchObject({ error: { code: -32_601 } })
    expect(await tell(message("tools/call", { arguments: {} }))).toMatchObject({ error: { code: -32_602 } })
  })
})

describe("the link of an agent", () => {
  it("comes from the secret, the way the page makes it", async () => {
    const link = await Effect.runPromise(linkOf("secret"))
    expect(link).toMatch(LINK)
    // web/src/public/agent.test.js has the same.
    expect(link).toBe("K7gNU3sdo-OL0wNhqoVWhr3g6s1xYv72")
  })
})
