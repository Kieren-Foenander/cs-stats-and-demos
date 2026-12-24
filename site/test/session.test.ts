import { Effect, Queue, Result, type Scope } from "effect"
import { describe, expect, it } from "vitest"
import { SteamNetwork } from "../src/steam/network.ts"
import { Kind } from "../src/steam/packets.ts"
import { SteamProblem } from "../src/steam/problem.ts"
import { openSession } from "../src/steam/session.ts"
import { DEMO, KEPT, PLAYED_AT, TOKEN, fakeSteam } from "./fake-steam.ts"

type Session = Effect.Success<ReturnType<typeof openSession>>

/** Runs against a fake Steam, whose line `cut` ends as a lost connection would. */
const withSteam = <A>(steam: ReturnType<typeof fakeSteam>, token: string, use: (session: Session, cut: Effect.Effect<void>) => Effect.Effect<A, SteamProblem, Scope.Scope>) =>
  Effect.gen(function* () {
    const incoming = yield* Queue.unbounded<Uint8Array, SteamProblem>()

    const send = (bytes: Uint8Array) => steam.answer(bytes).pipe(Effect.flatMap((replies) => Queue.offerAll(incoming, replies)), Effect.asVoid)
    const network = { connect: Effect.succeed({ send, incoming }) }
    const session = yield* openSession(token).pipe(Effect.provideService(SteamNetwork, network))

    return yield* use(session, Effect.asVoid(Queue.fail(incoming, new SteamProblem({ reason: "cut" }))))
  }).pipe(Effect.scoped, Effect.result, Effect.runPromise)

describe("asking Steam for a match", () => {
  it("signs in, says hello until the game's server answers and finds the demo", async () => {
    const steam = fakeSteam()
    const match = await withSteam(steam, TOKEN, (session) => session.findMatch(KEPT))
    expect(match).toEqual(Result.succeed({ matchId: KEPT.matchId, playedAt: PLAYED_AT, demo: DEMO }))
    expect(steam.heard.slice(0, 2)).toEqual([Kind.Hello, Kind.LogOn])
    expect(steam.heard.at(-1)).toBe(Kind.LogOff)
  })

  it("finds nothing for a match Valve does not have", async () => {
    expect(await withSteam(fakeSteam({ result: 1, deaf: 0 }), TOKEN, (session) => session.findMatch({ ...KEPT, matchId: 1n }))).toEqual(Result.succeed(undefined))
  })

  it("answers everyone who asks at once", async () => {
    const steam = fakeSteam({ result: 1, deaf: 0 })
    const all = await withSteam(steam, TOKEN, ({ findMatch }) => Effect.all([findMatch(KEPT), findMatch({ ...KEPT, matchId: 1n }), findMatch(KEPT)], { concurrency: "unbounded" }))
    expect(Result.map(all, (matches) => matches.map((match) => match?.demo))).toEqual(Result.succeed([DEMO, undefined, DEMO]))
  })

  it("says why Steam turned the account away", async () => {
    const turnedAway = await withSteam(fakeSteam({ result: 5, deaf: 0 }), TOKEN, (session) => session.findMatch(KEPT))
    expect(turnedAway).toEqual(Result.fail(new SteamProblem({ reason: "Steam turned the account away (result 5)" })))
  })

  it("does not wait for an answer on a line that is gone", async () => {
    const lost = await withSteam(fakeSteam({ result: 1, deaf: 0 }), TOKEN, (session, cut) => Effect.andThen(cut, Effect.andThen(Effect.sleep("20 millis"), session.findMatch({ ...KEPT, token: 1 }))))
    expect(Result.isFailure(lost)).toBe(true)
  })

  it("does not take just any words for a token", async () => {
    expect(Result.isFailure(await withSteam(fakeSteam(), "nonsense", (session) => session.findMatch(KEPT)))).toBe(true)
  })
})
