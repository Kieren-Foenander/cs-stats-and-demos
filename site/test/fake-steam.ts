import { BinaryReader, BinaryWriter, WireType } from "@bufbuild/protobuf/wire"
import { Effect } from "effect"
import { gzipSync } from "node:zlib"
import * as Packets from "../src/steam/packets.ts"

/** The match the fake has, and the one it says Valve has thrown away. */
export const KEPT = { matchId: 3230642215713767580n, outcomeId: 3230647599455273103n, token: 55788 }
export const KEPT_CODE = "CSGO-GADqf-jjyJ8-cSP2r-smZRo-TO2xK"
export const DEMO = "http://replay1.valve.net/730/003230647599455273103_0055788.dem.bz2"
export const PLAYED_AT = 1_505_938_811
export const ACCOUNT = 76561190000000001n
export const TOKEN = ["{}", JSON.stringify({ sub: String(ACCOUNT), aud: ["client"] }), "x"].map((part) => Buffer.from(part).toString("base64url")).join(".")

const SIGNED_ON: Packets.Header = { steamId: ACCOUNT, session: 77 }

const fromGame = (kind: number, body: BinaryWriter) =>
  Packets.packet(
    Packets.Kind.FromGame,
    Packets.headerOf(SIGNED_ON),
    new BinaryWriter().tag(1, WireType.Varint).uint32(Packets.CS2).tag(3, WireType.LengthDelimited).bytes(Packets.packet(kind, new BinaryWriter(), body)),
  )

const round = (map: string) => new BinaryWriter().tag(1, WireType.Varint).uint64(1n).tag(3, WireType.LengthDelimited).string(map).finish()

const matchList = (matches: ReadonlyArray<Uint8Array>) =>
  matches.reduce((list, match) => list.tag(4, WireType.LengthDelimited).bytes(match), new BinaryWriter().tag(1, WireType.Varint).uint32(Packets.GameKind.FullMatch))

const kept = () =>
  new BinaryWriter()
    .tag(1, WireType.Varint)
    .uint64(KEPT.matchId)
    .tag(2, WireType.Varint)
    .uint32(PLAYED_AT)
    .tag(5, WireType.LengthDelimited)
    .bytes(round(""))
    .tag(5, WireType.LengthDelimited)
    .bytes(round(DEMO))
    .finish()

const askedMatch = (body: Uint8Array) => {
  const reader = new BinaryReader(body)
  reader.tag()

  return BigInt(reader.uint64())
}

/** Several packets in one zipped message, as Steam likes to send them. */
const together = (packets: ReadonlyArray<Uint8Array>) => {
  const all = Buffer.concat(
    packets.flatMap((bytes) => {
      const size = Buffer.alloc(4)
      size.writeUInt32LE(bytes.length)

      return [size, bytes]
    }),
  )

  return Packets.packet(
    Packets.Kind.Multi,
    new BinaryWriter(),
    new BinaryWriter().tag(1, WireType.Varint).uint32(all.length).tag(2, WireType.LengthDelimited).bytes(gzipSync(all)),
  )
}

export interface FakeSteam {
  /** What Steam says to the sign-in. One is yes. */
  readonly result: number
  /** Hellos the game's server lets go by first. */
  readonly deaf: number
}

/** Plays Steam and the game's server: give it what the client sends and it gives back what they would answer. */
export const fakeSteam = ({ result, deaf }: FakeSteam = { result: 1, deaf: 1 }) => {
  let hellos = 0
  const heard: Array<number> = []

  const game = Effect.fn("game")(function* (body: Uint8Array) {
    const inner = yield* Packets.readFromGame(body)

    if (inner?.kind === Packets.GameKind.Hello) return ++hellos > deaf ? [fromGame(Packets.GameKind.Welcome, new BinaryWriter())] : []

    if (inner?.kind !== Packets.GameKind.FullMatch) return []

    return [fromGame(Packets.GameKind.MatchList, matchList(askedMatch(inner.body) === KEPT.matchId ? [kept()] : []))]
  })

  const answer = Effect.fn("answer")(function* (bytes: Uint8Array) {
    const [packet] = yield* Packets.readPackets(bytes)

    if (packet === undefined) return []
    heard.push(packet.kind)

    if (packet.kind === Packets.Kind.ToGame) return yield* game(packet.body)

    if (packet.kind !== Packets.Kind.LogOn) return []

    return [
      together([
        Packets.packet(5, new BinaryWriter(), new BinaryWriter()),
        Packets.packet(
          Packets.Kind.LogOnResponse,
          Packets.headerOf(SIGNED_ON),
          new BinaryWriter().tag(1, WireType.Varint).int32(result).tag(3, WireType.Varint).int32(9),
        ),
      ]),
    ]
  })

  return { answer, heard }
}
