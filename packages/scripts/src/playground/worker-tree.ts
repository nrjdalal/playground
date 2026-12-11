import { existsSync } from "node:fs"

// Stub: red first, built in the next commit.
export const workerTree = (main: string, name: string): { tree: string } | { error: string } =>
  existsSync(main) ? { error: `${name}: not built` } : { error: "not built" }
