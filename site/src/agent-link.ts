import { Effect } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"

/** Letters of a link: as good as impossible to guess, and still short enough to copy. */
const LONG = 32

export const LINK = /^[\w-]{32}$/

/**
 * The part of an agent's address that stands for one visitor. It is made from a secret that only their browser knows:
 * whoever has the link can ask the page for things, but cannot pose as the page.
 */
export const linkOf = (secret: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).pipe(
    Effect.map((digest) => Base64Url.encode(new Uint8Array(digest)).slice(0, LONG)),
  )
