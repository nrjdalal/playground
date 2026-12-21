import { z } from "zod"

// By relative path, as settings.ts imports, since the factory's hooks import this file from outside the package.
import { defineSettings } from "./settings"

const repo = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, "a repo as owner/name")
const pr = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+#\d+$/, "a PR as owner/name#number")
const repoOrPr = z
  .string()
  .regex(
    /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(#\d+)?$/,
    "a repo as owner/name, or a PR as owner/name#number",
  )

// The open-PR board the pr-board skill renders: the Inbox card it edits and the repos and PRs it groups and the merge order it draws as a tree; none until set, so a run only prints.
export const prBoardSettings = defineSettings({
  "prBoard.card": {
    default: "",
    description:
      "The Inbox card the pr-board skill edits in place with the board; empty, its render prints the board and edits nothing.",
    schema: z.union([z.literal(""), z.uuid()]),
  },
  "prBoard.hide": {
    default: [],
    description:
      "Repos as owner/name whose group, rows and merges the board's card leaves out; the fetch still reads and tracks their PRs.",
    schema: z.array(repo),
  },
  "prBoard.later": {
    default: [],
    description:
      "PRs the board lists under later with 💤, as owner/name#number, out of the ready line and the ETA lines.",
    schema: z.array(pr),
  },
  "prBoard.manual": {
    default: [],
    description:
      "Repos as owner/name whose merges wait on the owner's word, tagged (manual) on the board while every other repo reads (agentic), and single PRs as owner/name#number marked (manual) in an agentic repo; a listed draft whose gates all pass shows as ready.",
    schema: z.array(repoOrPr),
  },
  "prBoard.never": {
    default: [],
    description:
      "PRs the board lists under do not merge with 🚫, as owner/name#number, out of the ready line and the ETA lines.",
    schema: z.array(pr),
  },
  "prBoard.order": {
    default: [],
    description:
      "PRs in the order they should merge, as owner/name#number; the board lists the live ones together as a tree in that order, each after the first under it with a tree line (├ or └), closing up once one merges or closes.",
    schema: z.array(pr),
  },
  "prBoard.repos": {
    default: [],
    description:
      "The repos the board lists first, in this order, with every author's open PR, whose rows wait on a review and a tester and whose merges and ships the notes name; the gh account's own PRs in other repos follow.",
    schema: z.array(repo),
  },
})
