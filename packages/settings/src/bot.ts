import { z } from "zod"

// By relative path, as settings.ts imports, since tests outside the package import this file.
import { defineSettings } from "./settings"

// The rooms playground writes to outside bots in, one GitHub issue each: playground bot send posts there and ops-tick's bot-rooms beat reads there.
export const botSettings = defineSettings({
  "bot.rooms": {
    default: {} as Record<string, string>,
    description:
      "The outside bots the factory talks to, each name to the issue that is its room, as owner/name#number in a private repo: playground bot send comments there, and ops-tick hands each comment we did not post to the dispatcher as data.",
    schema: z
      .record(
        z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,29}$/, "a bot's name: lower-case letters, digits and hyphens"),
        z
          .string()
          .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+#[1-9]\d*$/, "an issue as owner/name#number"),
      )
      // our own comments under one name would read as the other bot's
      .refine(
        (rooms) =>
          new Set(Object.values(rooms).map((at) => at.toLowerCase())).size ===
          Object.keys(rooms).length,
        "two bots share one issue: give each its own room",
      ),
  },
})
