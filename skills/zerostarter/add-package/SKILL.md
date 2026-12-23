---
name: add-package
description: Add a new shared workspace package under packages/*. Use when creating a new @packages/<name>, whether a bundled library other workspaces import or a build-only script package that runs during a build or on demand (bun run <script>).
source: https://github.com/nrjdalal/zerostarter
---

> [!CAUTION]
> Synced from https://github.com/nrjdalal/zerostarter. Customize this skill or remove this note to stop syncing.

# Add a Package

The root `package.json` globs workspaces as `api/*`, `packages/*`, `web/*`. A shared package lives at `packages/<name>/` and is named `@packages/<name>`. Every package shares one shape, so copy an existing sibling rather than invent a layout.

## Pick the shape

- **Library** (`env`, `db`, `auth`, `config`): tsdown-built to `dist/` and imported by other workspaces through an `exports` map. Use it when code is consumed at runtime. A library lists in its own `dependencies` every package its exported types reference, the dependency's own types included (an auth library using zod's types through better-auth lists both), so tsdown's declaration build can resolve every referenced type and never falls back to `any`.
- **Build-only script** (`scripts`): never bundled, never imported at runtime, but for the one module a server's bundle inlines (Build-only script shape, below). Its `.ts` files run via `bun src/<x>.ts`, either during another package's build (`@packages/auth`'s `build` runs `bun ../scripts/src/generate-env.ts auth` first) or on demand from a root script (`bun run auth:schema` runs `auth-schema.ts`). Use it for build-time codegen, for regenerators of committed source, and for every new build, CI, or repo tooling script, as `AGENTS.md` requires.

## Common skeleton (both shapes)

```
packages/<name>/
├── package.json
├── tsconfig.json
└── src/
    └── index.ts        # source under src/, imported via @/ (a build-only script names its entry by function, e.g. generate-env.ts, not index.ts)
```

`package.json` fields shared by every package:

```jsonc
{
  "name": "@packages/<name>",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "check-types": "bun check --no-pretty"
  },
  "devDependencies": {
    "@packages/config": "workspace:*",
    "@types/bun": "catalog:",
    "@types/node": "catalog:",
    "typescript": "catalog:"
  }
}
```

`@packages/config` MUST be a devDependency: `tsconfig.json` extends it, and the `extends` cannot resolve without the dep. Keep deps and `exports` alphabetical (A→Z); catalog-versioned deps use `"catalog:"`, workspace deps use `"workspace:*"`.

`tsconfig.json` (identical to `env`/`db`/`auth`):

```json
{
  "extends": "@packages/config/tsconfig.json",
  "compilerOptions": {
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["**/*.ts", "**/*.tsx"],
  "exclude": ["node_modules"]
}
```

## Library shape (adds to the skeleton)

```jsonc
{
  // ...skeleton...
  "files": ["dist"],
  "exports": {
    ".": { "types": "./dist/index.d.mts", "default": "./dist/index.mjs" }
  },
  "scripts": {
    "build": "tsdown",
    "check-types": "bun check --no-pretty"
  },
  "dependencies": { /* runtime deps */ },
  "devDependencies": {
    "@packages/config": "workspace:*",
    "@types/bun": "catalog:",
    "@types/node": "catalog:",
    "tsdown": "catalog:",
    "typescript": "catalog:"
  }
}
```

Add one `exports` entry per `entry` file. An entry whose build only transpiles its source (no `define`, no env check in `build:prepare`) also takes `"bun": "./src/<entry>.ts"` between `types` and `default`, as `@packages/config` does, so a Bun script reads it in a worktree with no `dist`; `tests/packages/exports.test.ts` fails on a factory script's import that reads a `dist` with no build of its own first. `tsdown.config.ts` uses the shared helper, which validates env in `build:prepare`, emits tsc dts, and minifies: A package that ships more than one entry lists them all in `definePackageConfig({ entry: [...] })`, `src/index.ts` included, because the option replaces the default rather than extending it; `@packages/auth` is the worked example, with `src/access.ts` as a second entry so the web can import the pure rules without the auth runtime. A package that passes `tsconfig` (`definePackageConfig({ tsconfig: "tsconfig.build.json" })`) has the helper build its declarations from that file instead of `tsconfig.json`, since TypeScript 7.0 emitted a declaration for every file its tsconfig includes and wrote one for a file outside the package beside that file's source, which 7.1 does not; `api/hono` passes its `tsconfig.build.json`, which includes its top-level entries alone (`src/*.ts`), so a `src/bin` script that imports from `packages/` leaves nothing there.
A package whose entry imports another package's source through a `paths` entry, as `@packages/safe-delete` maps `@packages/config/kinds` to config's `src/kinds.ts` for the hook bundles, leaves that entry out of its `tsconfig.build.json`, so tsgo reads the other package's built declarations and writes nothing into its `src`.
Done when the package's build (`bunx tsdown` in its folder) leaves `git status` empty.

```ts
import { definePackageConfig } from "@packages/config/tsdown"
import { getSafeEnv } from "@packages/env"
import { env } from "@packages/env/<name>"

export default definePackageConfig({
  name: "@packages/<name>",
  env,
  getSafeEnv,
})
```

A package with no env of its own can pass another package's `env`/`getSafeEnv`, or (like `env` itself) call tsdown's `defineConfig` directly. `turbo.json`'s `build.outputs` already lists `dist/**`, so no turbo edit is needed.

## Build-only script shape (adds to the skeleton)

No `build`, no `exports`, no `files`, no `tsdown`; add only the script's own tool deps (e.g. `tldts`) as devDependencies. The one exception is a module a server's bundle inlines: the package exports it by its `src` file alone, as `packages/scripts` exports `./ops-machine/readings` for the API's System sampler and five more the API imports (its `exports` map lists each), the consumer still takes the package as a devDependency, and `turbo.json` lists that file and each one it imports as inputs of the consumer's builds and its type check (`tests/turbo.test.ts` names one missing for the API). A tool the script spawns inside another package rather than imports (the auth CLI, run from `packages/auth` so it reads that tsconfig's paths) is that package's devDependency, since `bunx` resolves it from the working directory. The entry is a Bun script using `Bun.*` / `import.meta.dir` / `node:*`, and `bun check` will not auto-include `@types/*` for it, so pin `types: ["bun"]` exactly as `packages/scripts` (the repo's Bun package) does:

```json
{
  "extends": "@packages/config/tsconfig.json",
  "compilerOptions": {
    "types": ["bun"],
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["**/*.ts", "**/*.tsx"],
  "exclude": ["node_modules"]
}
```

`types: ["bun"]` is the only line that differs from a library's tsconfig; `bun-types` pulls in the node references, so `@types/node` stays a devDep but needs no separate `types` entry. The consumer runs the script in its own `build`, e.g. `"build": "bun ../<name>/src/<script>.ts && tsdown"` (the same `bun <path>` sibling-script call `web/next` and `api/hono` use for `packages/scripts/src/*.ts`), and declares `"@packages/<name>": "workspace:*"` as a devDependency so `turbo prune` keeps it in the Docker build. Invoke it from the consumer's directory (the `bun ../<name>/...` form), not the repo root: a script that reads env inherits the cwd-relative `.env` load (`cwd/../../.env`) that `@packages/env/load-dotenv` performs, so running it from root silently misses `.env`. That load rides on the server targets, `api-hono`, `auth` and `db`, which each import `@/load-dotenv`. Two entrypoints deliberately do not: the `@packages/env` index, which carries only constants and `getSafeEnv`, and `web-next`, which client components import and so must stay free of `node:*`. A script reaching env through either of those imports `@packages/env/load-dotenv` itself, as `generate-env.ts` does.

Write any generated-but-disposable artifact to the repo-root `.generated/` dir (gitignored, dockerignored, removed by `bun run clean`), never inside a package; a regenerator whose output is committed source (`auth-schema.ts` writing `packages/db/src/schema/auth.ts`) writes that file in place and keeps its scratch in `.generated/`. `.generated/` is the one centralized home for generated-but-disposable files the build consumes, which keeps individual packages free of committed-or-not `*.generated.*` files. When you add a new generated artifact type, add it to `.gitignore`/`.dockerignore` and `packages/scripts/src/clean.ts` together.

## Wire it up

1. `bun install` from the repo root to link the new workspace (a fresh worktree also needs this before the pre-commit build; set `NODE_ENV=production SKIP_ENV_VALIDATION=true`).
2. In each consumer, add `"@packages/<name>": "workspace:*"` (a runtime `dependency` for a library, a `devDependency` for a build-only package) and import via `@packages/<name>` (or a subpath export).
3. Runtime code follows the `runtime-apis` skill: Bun-native APIs where they exist, else `node:`-prefixed built-ins.
4. Verify: `bunx turbo run check-types build` and `bun run test` are green and the new package appears in the run.

## Keep docs in sync

Adding a package touches the map. In the same change, update: the `packages/*` list in `AGENTS.md`/`CLAUDE.md`; the `codebase-map` skill's tree; and any skill whose globs name package paths (e.g. `runtime-apis`). See the `doc-sync` skill.

## Gotchas

- Missing `@packages/config` devDep → `tsconfig extends` fails to resolve. It is a dep, not just a base file.
- A Bun-script package without `types: ["bun"]` fails `check-types` with `Cannot find name 'Bun'` / `'node:...'` under `bun check`, even though the identical library config auto-includes fine. Pin `types` for script packages only.
- Keep `exports`, `entry`, and dependency lists alphabetical so they match their docs (`order-lists-alphabetically`).
