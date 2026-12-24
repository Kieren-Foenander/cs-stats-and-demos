import { Deferred, Effect, Queue, Result, Schedule, Schema, Semaphore } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import type { MatchKey } from "../share-code.ts"
import { SteamNetwork } from "./network.ts"
import * as Packets from "./packets.ts"
import { SteamProblem } from "./problem.ts"

const OK = 1

/** How long the game's server gets for one match. It answers within a second or not at all. */
const PATIENCE = "10 seconds"

const Claims = Schema.fromJsonString(Schema.Struct({ sub: Schema.String.check(Schema.isPattern(/^\d+$/)) }))

/** The account a refresh token is for, which it says itself. */
const accountOf = Effect.fn("accountOf")(function* (token: string) {
  const claims = Base64Url.decodeString(token.split(".")[1] ?? "")

  if (Result.isFailure(claims)) return yield* new SteamProblem({ reason: "STEAM_REFRESH_TOKEN is not a token" })
  const { sub } = yield* Schema.decodeEffect(Claims)(claims.success).pipe(Effect.mapError(() => new SteamProblem({ reason: "STEAM_REFRESH_TOKEN names no account" })))

  return BigInt(sub)
})

/**
 * Signs in to Steam, says it is playing CS2 and gives back a way to ask the game's server for
 * matches. All of it ends with the scope it was opened in.
 */
export const openSession = Effect.fn("openSession")(function* (token: string) {
  const network = yield* SteamNetwork
  const steamId = yield* accountOf(token)
  const line = yield* network.connect
  const signedOn = yield* Deferred.make<Packets.Header, SteamProblem>()
  const welcomed = yield* Deferred.make<void, SteamProblem>()
  const broken = yield* Deferred.make<never, SteamProblem>()
  const answers = yield* Queue.unbounded<ReadonlyArray<Packets.FoundMatch>>()
  const oneByOne = yield* Semaphore.make(1)

  const heedGame = Effect.fn("heedGame")(function* (body: Uint8Array) {
    const inner = yield* Packets.readFromGame(body)

    if (inner?.kind === Packets.GameKind.Welcome) yield* Deferred.succeed(welcomed, undefined)
    else if (inner?.kind === Packets.GameKind.MatchList) yield* Queue.offer(answers, yield* Packets.readMatches(inner.body))
  })

  const heedLogOn = Effect.fn("heedLogOn")(function* ({ body, header }: Packets.Packet) {
    const { result, heartbeat } = yield* Packets.readLogOn(body)

    if (result !== OK) return yield* new SteamProblem({ reason: `Steam turned the account away (result ${result})` })
    yield* line.send(Packets.heartBeat(header)).pipe(Effect.repeat(Schedule.spaced(`${Math.max(heartbeat, 5)} seconds`)), Effect.forkScoped)
    yield* Deferred.succeed(signedOn, header)
  })

  const heed = (packet: Packets.Packet) => {
    if (packet.kind === Packets.Kind.LogOnResponse) return heedLogOn(packet)

    if (packet.kind === Packets.Kind.FromGame) return heedGame(packet.body)

    if (packet.kind === Packets.Kind.LoggedOff) return Effect.fail(new SteamProblem({ reason: "Steam signed the account out" }))

    return Effect.void
  }

  yield* Queue.take(line.incoming).pipe(
    Effect.flatMap(Packets.readPackets),
    Effect.flatMap(Effect.forEach(heed)),
    Effect.forever,
    Effect.catch((problem) => Deferred.fail(broken, problem)),
    Effect.forkScoped,
  )

  /** Waits for something that no longer comes once the line is gone. */
  const orBroken = <A, E>(wait: Effect.Effect<A, E>, late: string) =>
    Effect.raceFirst(wait, Deferred.await(broken)).pipe(
      Effect.timeoutOrElse({ duration: PATIENCE, orElse: () => Effect.fail(new SteamProblem({ reason: late })) }),
    )

  yield* line.send(Packets.hello())
  yield* line.send(Packets.logOn(steamId, token))
  const header = yield* orBroken(Deferred.await(signedOn), "Steam did not answer the sign-in")
  yield* Effect.addFinalizer(() => Effect.ignore(line.send(Packets.logOff(header))))
  yield* line.send(Packets.playing(header))
  // The game's server misses the first hello when it comes before Steam has passed on who is playing.
  const greeting = yield* line.send(Packets.gameHello(header)).pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped)
  yield* orBroken(Deferred.await(welcomed), "The game's server did not say hello")
  yield* Effect.sync(() => greeting.interruptUnsafe())

  /** One at a time: the answers do not say which question they belong to when there is no such match. */
  const findMatch = Effect.fn("findMatch")(function* (key: MatchKey) {
    yield* Queue.clear(answers)
    yield* line.send(Packets.askForMatch(header, key))
    const matches = yield* orBroken(Queue.take(answers), "The game's server did not answer")

    return matches.find(({ matchId }) => matchId === key.matchId)
  }, oneByOne.withPermits(1))

  return { findMatch }
})
