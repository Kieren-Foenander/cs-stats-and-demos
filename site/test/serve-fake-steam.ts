import { Effect } from "effect"
import { KEPT_CODE, TOKEN, fakeSteam } from "./fake-steam.ts"

/**
 * Plays Steam on this computer, for trying share codes with `alchemy dev` and no account:
 *
 *   bun test/serve-fake-steam.ts <a .dem.bz2 file>
 *
 * It prints how to start the website against it, and the share code it knows.
 */
const PORT = 7300

Bun.serve<{ readonly steam: ReturnType<typeof fakeSteam> }>({
  port: PORT,
  fetch(request, server) {
    if (new URL(request.url).pathname.endsWith(".dem.bz2")) return new Response(Bun.file(process.argv[2] ?? ""))

    if (server.upgrade(request, { data: { steam: fakeSteam() } })) return undefined

    return Response.json({ response: { serverlist: [{ endpoint: `ws://localhost:${PORT}/`, type: "websockets" }] } })
  },
  websocket: {
    async message(socket, message) {
      const replies = await Effect.runPromise(socket.data.steam.answer(new Uint8Array(Buffer.from(message))))

      for (const reply of replies) socket.sendBinary(new Uint8Array(reply))
    },
  },
})

console.log(`STEAM_DIRECTORY=http://localhost:${PORT} DEMO_SERVER=http://localhost:${PORT} STEAM_REFRESH_TOKEN=${TOKEN} bun run dev`)

console.log(KEPT_CODE)
