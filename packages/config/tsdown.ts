import { type CopyEntry, defineConfig } from "tsdown"

type BundleDeps = {
  neverBundle?: (string | RegExp)[]
  alwaysBundle?: (string | RegExp)[]
}

// Shared tsdown config for the backend packages: validates env in build:prepare via the caller's getSafeEnv (passed in so this package stays env-agnostic, avoiding a config<->env cycle), emits dts, and minifies. Callers supply only their name, env, and any bundle overrides.
export function definePackageConfig(options: {
  name: string
  env: Record<string, unknown>
  getSafeEnv: (env: Record<string, unknown>, name?: string) => unknown
  // Files the build copies into dist beside the code, for an asset the runtime reads from disk.
  copy?: CopyEntry[]
  define?: Record<string, string>
  deps?: BundleDeps
  // The entry list for a package that ships more than one, replacing rather than adding to the default, so a caller listing extras restates src/index.ts too.
  entry?: string[]
  // The tsconfig the declaration step reads in place of tsconfig.json: TypeScript 7.0 emitted a declaration for every file its tsconfig includes, and wrote one for a file outside the package beside that file's source, which 7.1 does not.
  tsconfig?: string
}) {
  const { name, env, getSafeEnv, copy, define, deps, entry, tsconfig } = options

  return [
    defineConfig({
      ...(copy ? { copy } : {}),
      ...(define ? { define } : {}),
      ...(deps ? { deps } : {}),
      entry: entry ?? ["src/index.ts"],
      hooks: {
        "build:prepare": () => {
          getSafeEnv(env, name)
        },
      },
      minify: true,
      ...(tsconfig ? { tsconfig } : {}),
    }),
  ]
}
