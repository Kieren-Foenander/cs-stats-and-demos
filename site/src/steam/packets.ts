import { BinaryReader, BinaryWriter, WireType } from "@bufbuild/protobuf/wire"
import { Effect } from "effect"
import type { MatchKey } from "../share-code.ts"
import { SteamProblem } from "./problem.ts"

/**
 * The few of Steam's messages it takes to ask for one match, by the numbers in Valve's own protocol
 * files (https://github.com/SteamDatabase/Protobufs). A packet is a kind, a header and a body, and
 * what the game's server is sent travels as a packet of its own inside one of Steam's.
 */
export const Kind = {
  Multi: 1,
  HeartBeat: 703,
  LogOff: 706,
  GamesPlayed: 742,
  LogOnResponse: 751,
  LoggedOff: 757,
  ToGame: 5452,
  FromGame: 5453,
  LogOn: 5514,
  Hello: 9805,
} as const

export const GameKind = { Welcome: 4004, Hello: 4006, MatchList: 9139, FullMatch: 9147 } as const

export const CS2 = 730

/** Steam's version of its own protocol. */
const PROTOCOL = 65_580

/** Set on the kind of every packet that is written in protocol buffers, which is all of them by now. */
const PROTOBUF = 0x8000_0000

/** What the game says it is. Its server only turns away ones that are much older. */
const GAME_VERSION = 2_000_244
const WINDOWS_11 = 20

export interface Header {
  readonly steamId: bigint
  readonly session: number
}

export interface Packet {
  readonly kind: number
  readonly header: Header
  readonly body: Uint8Array
}

export const NOBODY: Header = { steamId: 0n, session: 0 }

export const packet = (kind: number, header: BinaryWriter, body: BinaryWriter) => {
  const [top, rest] = [header.finish(), body.finish()]
  const bytes = new Uint8Array(8 + top.length + rest.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, (kind | PROTOBUF) >>> 0, true)
  view.setUint32(4, top.length, true)
  bytes.set(top, 8)
  bytes.set(rest, 8 + top.length)

  return bytes
}

export const headerOf = ({ steamId, session }: Header) =>
  new BinaryWriter().tag(1, WireType.Bit64).fixed64(steamId).tag(2, WireType.Varint).int32(session)

/** Goes through the fields of a message. `read` takes the ones it knows and says whether it did. */
const eachField = (bytes: Uint8Array, read: (field: number, reader: BinaryReader) => boolean) => {
  const reader = new BinaryReader(bytes)

  while (reader.pos < reader.len) {
    const [field, type] = reader.tag()

    if (!read(field, reader)) reader.skip(type, field)
  }
}

const split = (bytes: Uint8Array): Packet => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kind = (view.getUint32(0, true) & ~PROTOBUF) >>> 0
  const end = 8 + view.getUint32(4, true)
  let steamId = 0n
  let session = 0

  eachField(bytes.subarray(8, end), (field, reader) => {
    if (field === 1) steamId = BigInt(reader.fixed64())
    else if (field === 2) session = reader.int32()
    else return false

    return true
  })

  return { kind, header: { steamId, session }, body: bytes.subarray(end) }
}

const unzip = (bytes: Uint8Array) =>
  Effect.tryPromise({
    try: async () => new Uint8Array(await new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()),
    catch: () => new SteamProblem({ reason: "Steam sent something that does not unpack" }),
  })

/** What cannot be read is a problem with what was sent, not a fault in here. */
const reading = <A>(read: () => A) => Effect.try({ try: read, catch: () => new SteamProblem({ reason: "Steam sent something unreadable" }) })

/** The packets in one message of the socket: Steam sends several at a time in one, often zipped. */
export const readPackets: (bytes: Uint8Array) => Effect.Effect<ReadonlyArray<Packet>, SteamProblem> = Effect.fn("readPackets")(function* (bytes) {
  const outer = yield* reading(() => split(bytes))

  if (outer.kind !== Kind.Multi) return [outer]

  const { zipped, held } = yield* reading(() => {
    let zipped = false
    let held = new Uint8Array()

    eachField(outer.body, (field, reader) => {
      if (field === 1) zipped = reader.uint32() > 0
      else if (field === 2) held = new Uint8Array(reader.bytes())
      else return false

      return true
    })

    return { zipped, held }
  })

  const all = zipped ? yield* unzip(held) : held

  return yield* reading(() => {
    const view = new DataView(all.buffer, all.byteOffset, all.byteLength)
    const packets: Array<Packet> = []

    for (let at = 0; at < all.length; ) {
      const size = view.getUint32(at, true)
      packets.push(split(all.subarray(at + 4, at + 4 + size)))
      at += 4 + size
    }

    return packets
  })
})

export const hello = () => packet(Kind.Hello, headerOf(NOBODY), new BinaryWriter().tag(1, WireType.Varint).uint32(PROTOCOL))

/** Signs in with a refresh token, which names its own account. */
export const logOn = (steamId: bigint, token: string) =>
  packet(
    Kind.LogOn,
    headerOf({ steamId, session: 0 }),
    new BinaryWriter()
      .tag(1, WireType.Varint)
      .uint32(PROTOCOL)
      .tag(6, WireType.LengthDelimited)
      .string("english")
      .tag(7, WireType.Varint)
      .uint32(WINDOWS_11)
      .tag(102, WireType.Varint)
      .bool(true)
      .tag(108, WireType.LengthDelimited)
      .string(token),
  )

export const logOff = (header: Header) => packet(Kind.LogOff, headerOf(header), new BinaryWriter())

export const heartBeat = (header: Header) => packet(Kind.HeartBeat, headerOf(header), new BinaryWriter())

/** The game's server only talks to someone who is in the game. */
export const playing = (header: Header) =>
  packet(
    Kind.GamesPlayed,
    headerOf(header),
    new BinaryWriter().tag(1, WireType.LengthDelimited).bytes(new BinaryWriter().tag(2, WireType.Bit64).fixed64(BigInt(CS2)).finish()),
  )

const toGame = (header: Header, kind: number, body: BinaryWriter) =>
  packet(
    Kind.ToGame,
    headerOf(header).tag(3, WireType.Varint).uint32(CS2),
    new BinaryWriter()
      .tag(1, WireType.Varint)
      .uint32(CS2)
      .tag(2, WireType.Varint)
      .uint32((kind | PROTOBUF) >>> 0)
      .tag(3, WireType.LengthDelimited)
      .bytes(packet(kind, new BinaryWriter(), body)),
  )

export const gameHello = (header: Header) => toGame(header, GameKind.Hello, new BinaryWriter().tag(1, WireType.Varint).uint32(GAME_VERSION))

export const askForMatch = (header: Header, { matchId, outcomeId, token }: MatchKey) =>
  toGame(
    header,
    GameKind.FullMatch,
    new BinaryWriter().tag(1, WireType.Varint).uint64(matchId).tag(2, WireType.Varint).uint64(outcomeId).tag(3, WireType.Varint).uint32(token),
  )

export const readLogOn = (body: Uint8Array) =>
  reading(() => {
    // Two is Steam's plain "failed", which an answer without a result means.
    let result = 2
    let heartbeat = 0

    eachField(body, (field, reader) => {
      if (field === 1) result = reader.int32()
      else if (field === 3) heartbeat = reader.int32()
      else return false

      return true
    })

    return { result, heartbeat }
  })

/** The packet of the game's server inside one of Steam's. */
export const readFromGame = (body: Uint8Array) =>
  reading(() => {
    let held: Packet | undefined

    eachField(body, (field, reader) => {
      if (field !== 3) return false
      held = split(reader.bytes())

      return true
    })

    return held
  })

export interface FoundMatch {
  readonly matchId: bigint
  /** When it was played, in seconds since 1970. */
  readonly playedAt: number
  /** Where Valve keeps the demo. Empty once it is gone. */
  readonly demo: string
}

/** Only the last round of a match says where its demo is, in the place of the map's name. */
const demoOf = (round: Uint8Array) => {
  let demo = ""

  eachField(round, (field, reader) => {
    if (field !== 3) return false
    demo = reader.string()

    return true
  })

  return demo
}

export const readMatches = (body: Uint8Array) =>
  reading(() => {
    const matches: Array<FoundMatch> = []

    eachField(body, (field, reader) => {
      if (field !== 4) return false
      let matchId = 0n
      let playedAt = 0
      let demo = ""

      eachField(reader.bytes(), (part, inner) => {
        if (part === 1) matchId = BigInt(inner.uint64())
        else if (part === 2) playedAt = inner.uint32()
        else if (part === 4 || part === 5) demo = demoOf(inner.bytes()) || demo
        else return false

        return true
      })

      matches.push({ matchId, playedAt, demo })

      return true
    })

    return matches
  })
