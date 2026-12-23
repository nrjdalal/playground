import { defineConfig } from "tsdown"

export default defineConfig({
  entry: [
    "src/accounts.ts",
    "src/console.ts",
    "src/delete-targets.ts",
    "src/inbox.ts",
    "src/kinds.ts",
    "src/org.ts",
    "src/org-sessions.ts",
    "src/schedule.ts",
    "src/session-state.ts",
    "src/site.ts",
    "src/ssh-probe.ts",
    "src/threads.ts",
    "src/tunnel.ts",
    "src/ui-spec.ts",
    "src/verdicts.ts",
  ],
  minify: true,
  outDir: "dist",
})
