import { Data, Effect } from "effect"

/** What a match share code stands for: the three numbers the game asks its server for a match with. */
export interface MatchKey {
  readonly matchId: bigint
  readonly outcomeId: bigint
  readonly token: number
}

export class BadShareCode extends Data.TaggedError("BadShareCode")<{}> {
  override get message() {
    return "That is not a match share code. They look like CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx."
  }
}

/** Letters and digits that are hard to mix up, in the game's order. */
const LETTERS = "ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789"
const BASE = BigInt(LETTERS.length)

/** Two numbers of 64 bits and one of 16. */
const BITS = 144n
const CODE = /CSGO((?:-[A-HJ-Za-hijkmnopqrstuvwxyz2-9]{5}){5})/

const byteSwapped = (value: bigint, bytes: number) => {
  let left = value
  let swapped = 0n

  for (let byte = 0; byte < bytes; byte++) {
    swapped = (swapped << 8n) | (left & 0xffn)
    left >>= 8n
  }

  return swapped
}

/** The code in what someone pasted, which may be a whole steam:// link. */
export const shareCodeIn = (pasted: string): Effect.Effect<string, BadShareCode> => {
  const letters = CODE.exec(pasted)?.[1]

  return letters === undefined ? Effect.fail(new BadShareCode()) : Effect.succeed(`CSGO${letters}`)
}

export const readShareCode = (code: string): Effect.Effect<MatchKey, BadShareCode> => {
  const letters = code.replace(/^CSGO/, "").replaceAll("-", "").split("").reverse()
  let value = 0n

  for (const letter of letters) value = value * BASE + BigInt(LETTERS.indexOf(letter))

  // More than the three numbers hold: every letter is fine, but the game never made this code.
  if (value >> BITS !== 0n) return Effect.fail(new BadShareCode())

  return Effect.succeed({
    matchId: byteSwapped(value >> 80n, 8),
    outcomeId: byteSwapped((value >> 16n) & 0xffff_ffff_ffff_ffffn, 8),
    token: Number(byteSwapped(value & 0xffffn, 2)),
  })
}
