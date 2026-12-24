import { BunFileSystem, BunRuntime } from "@effect/platform-bun"
import { Config, Effect, FileSystem, Result, Schema } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import QRCode from "qrcode"
import { SteamProblem } from "../src/steam/problem.ts"

/**
 * Signs a spare Steam account in for the website, by scanning a code with the Steam phone app:
 *
 *   bun run steam
 *
 * (`bun tools/steam-sign-in.ts <file>` keeps it somewhere else.)
 *
 * There is no password to type. What Steam hands out lets the website act as that account for about
 * half a year, so it only goes into site/.env, which git leaves alone and only you can read.
 */
const SERVICE = Config.String("STEAM_SIGN_IN").pipe(Config.withDefault("https://api.steampowered.com/IAuthenticationService"))
const FILE = process.argv[2] ?? new URL("../.env", import.meta.url).pathname
const NAME = "STEAM_REFRESH_TOKEN"

/** Tokens for Steam's own program are the only ones its servers for games take. */
const STEAM_CLIENT = 1
const WINDOWS_11 = 20
const DESKTOP = 1
const OK = "1"
const FORGOTTEN = new Set(["9", "27"])

/** Steam sends its long numbers as text. */
const Begun = Schema.fromJsonString(
  Schema.Struct({
    response: Schema.Struct({ client_id: Schema.String, request_id: Schema.String, challenge_url: Schema.String, interval: Schema.optional(Schema.Number) }),
  }),
)

const Polled = Schema.fromJsonString(
  Schema.Struct({
    response: Schema.Struct({
      new_client_id: Schema.optional(Schema.String),
      new_challenge_url: Schema.optional(Schema.String),
      had_remote_interaction: Schema.optional(Schema.Boolean),
      refresh_token: Schema.optional(Schema.String),
      account_name: Schema.optional(Schema.String),
    }),
  }),
)

const Claims = Schema.fromJsonString(Schema.Struct({ aud: Schema.Array(Schema.String) }))
const problem = (reason: string) => new SteamProblem({ reason })

const unreadable = () => problem("Steam sent something unreadable")

const ask = Effect.fn("ask")(function* (method: string, input: string) {
  const service = yield* Effect.orDie(SERVICE)

  const reply = yield* Effect.tryPromise({
    try: async () => {
      const reply = await fetch(`${service}/${method}/v1/`, { method: "POST", body: new URLSearchParams({ input_json: input }), signal: AbortSignal.timeout(20_000) })

      return { result: reply.headers.get("x-eresult") ?? "", body: await reply.text() }
    },
    catch: () => problem("Steam is out of reach"),
  })

  if (FORGOTTEN.has(reply.result)) return yield* problem("Nobody approved the code in time. Run this again for a new one.")

  if (reply.result !== OK) return yield* problem(`Steam said no (result ${reply.result})`)

  return reply.body
})

const show = Effect.fn("show")(function* (address: string) {
  const code = yield* Effect.promise(() => QRCode.toString(address, { type: "terminal", small: true }))
  yield* Effect.sync(() => console.log(`\n${code}\nScan this with the Steam app of the spare account: Steam Guard, Scan a QR code.`))
})

const waitForPhone = Effect.fn("waitForPhone")(function* () {
  const device = { device_friendly_name: "omarCS website", platform_type: STEAM_CLIENT, os_type: WINDOWS_11, gaming_device_type: DESKTOP }
  const beginning = yield* ask("BeginAuthSessionViaQR", JSON.stringify({ device_details: device, website_id: "Client" }))
  const { response: begun } = yield* Schema.decodeEffect(Begun)(beginning).pipe(Effect.mapError(unreadable))
  let client = begun.client_id
  let scanned = false
  yield* show(begun.challenge_url)

  for (;;) {
    yield* Effect.sleep(`${begun.interval ?? 5} seconds`)
    const news = yield* ask("PollAuthSessionStatus", JSON.stringify({ client_id: client, request_id: begun.request_id }))
    const { response: now } = yield* Schema.decodeEffect(Polled)(news).pipe(Effect.mapError(unreadable))

    if (now.refresh_token) return { token: now.refresh_token, account: now.account_name ?? "the account" }
    client = now.new_client_id ?? client

    if (now.new_challenge_url) yield* show(now.new_challenge_url)

    if (now.had_remote_interaction && !scanned) {
      scanned = true
      yield* Effect.sync(() => console.log("Scanned. Now approve it on the phone."))
    }
  }
})

/** Whether Steam's servers for games will take the token. */
const isForGames = (token: string) =>
  Result.match(Base64Url.decodeString(token.split(".")[1] ?? ""), {
    onFailure: () => Effect.succeed(false),
    onSuccess: (claims) =>
      Schema.decodeEffect(Claims)(claims).pipe(
        Effect.map(({ aud }) => aud.includes("client")),
        Effect.catch(() => Effect.succeed(false)),
      ),
  })

/** Puts the token into the file, and leaves everything else in there as it is. */
const keep = Effect.fn("keep")(function* (token: string) {
  const files = yield* FileSystem.FileSystem
  const before = (yield* files.exists(FILE)) ? yield* files.readFileString(FILE) : ""
  const others = before.split("\n").filter((line) => line !== "" && !line.startsWith(`${NAME}=`))
  yield* files.writeFileString(FILE, "", { mode: 0o600 })
  yield* files.chmod(FILE, 0o600)
  yield* files.writeFileString(FILE, [...others, `${NAME}=${token}`, ""].join("\n"))
})

const signIn = Effect.gen(function* () {
  const { token, account } = yield* waitForPhone()

  if (!(yield* isForGames(token))) return yield* problem("Steam handed out a sign-in that does not work for games. Nothing was kept.")
  yield* keep(token)
  yield* Effect.sync(() => console.log(`Signed in as ${account}. The sign-in is in site/.env.`))
})

signIn.pipe(
  Effect.catchTag("SteamProblem", ({ reason }) => Effect.sync(() => {
    console.error(reason)
    process.exitCode = 1
  })),
  Effect.provide(BunFileSystem.layer),
  BunRuntime.runMain,
)
