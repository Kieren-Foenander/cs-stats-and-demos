import { Data } from "effect"

/** Steam is out of reach, turned us away or did not answer. The reason is for the logs, not for visitors. */
export class SteamProblem extends Data.TaggedError("SteamProblem")<{ readonly reason: string }> {
  override get message() {
    return this.reason
  }
}
