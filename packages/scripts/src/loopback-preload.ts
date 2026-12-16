// Bun preload for a ZeroStarter tester's API: every Bun.serve binds 127.0.0.1 unless it names a hostname. Load it with BUN_OPTIONS=--preload=<this file>, the = form, since a space makes bun run print its usage and exit.
type Options = Parameters<typeof Bun.serve>[0]
const serve = Bun.serve.bind(Bun)
Bun.serve = ((options: Options) =>
  serve({ hostname: "127.0.0.1", ...options } as Options)) as typeof Bun.serve
