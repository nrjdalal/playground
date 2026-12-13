import { z } from "zod"

// By relative path, as settings.ts imports, since the factory's hooks import this file from outside the package.
import { defineSettings } from "./settings"

const repo = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, "a repo as owner/name")
const pr = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+#\d+$/, "a PR as owner/name#number")

// The open-PR board the pr-board skill renders: the Inbox card it edits and the repos and PRs it groups and the merge order it marks; none until set, so a run only prints.
export const prBoardSettings = defineSettings({
  "prBoard.after": {
    default: {},
    description:
      "PRs the board marks ⛓️, each mapped to the PR it merges after, as owner/name#number to owner/name#number; an entry drops off the board once its target merges or closes.",
    schema: z.record(pr, pr),
  },
  "prBoard.card": {
    default: "",
    description:
      "The Inbox card the pr-board skill edits in place with the board; empty, its render prints the board and edits nothing.",
    schema: z.union([z.literal(""), z.uuid()]),
  },
  "prBoard.later": {
    default: [],
    description:
      "PRs the board lists under later with 💤, as owner/name#number, out of the ready line and the ETA lines.",
    schema: z.array(pr),
  },
  "prBoard.never": {
    default: [],
    description:
      "PRs the board lists under do not merge with 🚫, as owner/name#number, out of the ready line and the ETA lines.",
    schema: z.array(pr),
  },
  "prBoard.repos": {
    default: [],
    description:
      "The repos the board lists first, in this order, with every author's open PR, whose rows wait on a review and a tester and whose merges and ships the notes name; the gh account's own PRs in other repos follow.",
    schema: z.array(repo),
  },
})
