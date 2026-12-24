import { expect, test } from "bun:test";
import { linkOf } from "./agent.js";

// site/test/mcp.test.ts has the same: the website has to come to the same link.
test("the address for an agent comes from the secret and does not give it away", async () => {
  expect(await linkOf("secret")).toBe("K7gNU3sdo-OL0wNhqoVWhr3g6s1xYv72");
});
