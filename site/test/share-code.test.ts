import { Effect, Result } from "effect"
import { describe, expect, it } from "vitest"
import { demoAddress } from "../src/demo.ts"
import { readShareCode, shareCodeIn } from "../src/share-code.ts"
import { KEPT, KEPT_CODE } from "./fake-steam.ts"

const found = (pasted: string) => Effect.runSync(Effect.result(shareCodeIn(pasted)))

describe("share codes", () => {
  it("reads the three numbers of a match", () => {
    expect(Effect.runSync(readShareCode(KEPT_CODE))).toEqual(KEPT)
  })

  it("finds the code in what the game copies", () => {
    expect(found(`steam://rungame/730/76561202255233023/+csgo_download_match%20${KEPT_CODE}`)).toEqual(Result.succeed(KEPT_CODE))
    expect(found(`  ${KEPT_CODE}\n`)).toEqual(Result.succeed(KEPT_CODE))
  })

  it("turns away what is not a code", () => {
    for (const pasted of ["", "CSGO-U6MWi-hYFWJ", "CSGO-U6MWi-hYFWJ-opPwD-JciHm-qOij0", "https://example.com"]) expect(Result.isFailure(found(pasted))).toBe(true)
    expect(Result.isFailure(Effect.runSync(Effect.result(readShareCode("CSGO-99999-99999-99999-99999-99999"))))).toBe(true)
  })
})

describe("demo addresses", () => {
  it("takes the ones of Valve's servers", () => {
    expect(demoAddress("http://replay423.valve.net/730/003230647599455273103_0789654669.dem.bz2")).toBe("http://replay423.valve.net/730/003230647599455273103_0789654669.dem.bz2")
  })

  it("never goes anywhere else", () => {
    const others = [
      "",
      "de_dust2",
      "http://replay1.valve.net.evil.test/730/1_1.dem.bz2",
      "http://evil.test/?http://replay1.valve.net/730/1_1.dem.bz2",
      "http://replay1.valve.net/730/../1_1.dem.bz2",
      "http://user@replay1.valve.net/730/1_1.dem.bz2",
      "file:///etc/passwd",
    ]

    for (const address of others) expect(demoAddress(address)).toBeUndefined()
  })
})
