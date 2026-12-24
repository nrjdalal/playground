import { type Repos, reposOf } from "./kinds"

// The repositories with neither key set, as a machine with no store reads them; in a file of its own, since it runs git as it loads, which a reader of kinds.ts alone must not.
export const UNSET_REPOS: Repos = reposOf({ schemaVersion: 1, values: {} })
