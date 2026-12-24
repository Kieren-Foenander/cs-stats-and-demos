import { Config, Context, Effect, Layer, Queue, Schema, type Scope } from "effect"
import { SteamProblem } from "./problem.ts"

const DIRECTORY = "https://api.steampowered.com/ISteamDirectory/GetCMListForConnect/v1/?cellid=0&cmtype=websockets"

const Directory = Schema.Struct({
  response: Schema.Struct({ serverlist: Schema.Array(Schema.Struct({ endpoint: Schema.String, type: Schema.String })) }),
})

/** A line to one of Steam's servers. What comes in fails once the line is gone. */
export interface SteamLine {
  readonly send: (bytes: Uint8Array) => Effect.Effect<void, SteamProblem>
  readonly incoming: Queue.Dequeue<Uint8Array, SteamProblem>
}

export class SteamNetwork extends Context.Service<SteamNetwork, { readonly connect: Effect.Effect<SteamLine, SteamProblem, Scope.Scope> }>()("SteamNetwork") {}

const lost = (reason: string) => new SteamProblem({ reason })

/** Steam's servers that take connections where websites do, nearest first. */
const servers = Effect.fn("steamServers")(function* (directory: string) {
  const reply = yield* Effect.tryPromise({
    try: async () => (await fetch(directory, { signal: AbortSignal.timeout(10_000) })).text(),
    catch: () => lost("Steam's list of servers is out of reach"),
  })

  const { response } = yield* Schema.decodeEffect(Schema.fromJsonString(Directory))(reply).pipe(Effect.mapError(() => lost("Steam's list of servers is unreadable")))

  return response.serverlist.flatMap(({ endpoint, type }) => (type === "websockets" ? [endpoint] : []))
})

/** Opens a line that closes with its scope. */
export const openLine = Effect.fn("openLine")(function* (address: string) {
  const incoming = yield* Queue.unbounded<Uint8Array, SteamProblem>()

  const socket = yield* Effect.acquireRelease(
    Effect.callback<WebSocket, SteamProblem>((resume) => {
      const socket = new WebSocket(address)
      socket.binaryType = "arraybuffer"
      socket.addEventListener("open", () => resume(Effect.succeed(socket)))
      socket.addEventListener("message", ({ data }: MessageEvent) => {
        if (data instanceof ArrayBuffer) Queue.offerUnsafe(incoming, new Uint8Array(data))
      })

      for (const end of ["close", "error"] as const) {
        socket.addEventListener(end, () => {
          resume(Effect.fail(lost("Steam did not take the connection")))
          Effect.runFork(Queue.fail(incoming, lost("Steam closed the connection")))
        })
      }
    }).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(lost("Steam did not take the connection in time")) })),
    (socket) => Effect.sync(() => socket.close()),
  )

  const send = (bytes: Uint8Array) =>
    Effect.try({ try: () => socket.send(new Uint8Array(bytes)), catch: () => lost("Steam's line is closed") })

  return { send, incoming } satisfies SteamLine
})

/** Tests and `alchemy dev` can play Steam themselves with STEAM_DIRECTORY. */
const directory = Config.String("STEAM_DIRECTORY").pipe(Config.withDefault(DIRECTORY))

export const steamNetwork = Layer.effect(SteamNetwork)(
  Effect.map(Effect.orDie(directory), (directory) => ({
    connect: Effect.gen(function* () {
      const [first, ...others] = yield* servers(directory)

      if (first === undefined) return yield* lost("Steam lists no servers")

      return yield* Effect.firstSuccessOf([first, ...others.slice(0, 2)].map((endpoint) => openLine(cmAddress(endpoint))))
    }),
  })),
)

const cmAddress = (endpoint: string) => (endpoint.includes("://") ? endpoint : `wss://${endpoint}/cmsocket/`)
