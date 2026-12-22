import { chmodSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// each try's limit: long enough for a fake bun under load, where 1s timed a fake's answer out, and short enough for a hang
export const TRY_MS = "4000"

export type Row = [pkg: string, id: string, severity: string, range?: string]

// a bun.lock that holds each package at the versions given, else at 1.0.0, under a comment line with bun audit --json's answer for the rows, each advisory on every version under 2.0.0 unless its row names another range
export const lockWith = (versions: Record<string, string[]>, ...rows: Row[]) => {
  const found: Record<string, object[]> = {}
  for (const [pkg, id, severity, range = "<2.0.0"] of rows)
    (found[pkg] ??= []).push({
      id: 1,
      severity,
      title: `${pkg} is unsafe`,
      url: `https://github.com/advisories/${id}`,
      vulnerable_versions: range,
    })
  const held = { ...Object.fromEntries(rows.map(([pkg]) => [pkg, ["1.0.0"]])), ...versions }
  const packages = Object.entries(held).flatMap(([pkg, list]) =>
    list.map((version, i) => [i ? `parent${i}/${pkg}` : pkg, [`${pkg}@${version}`]]),
  )
  return `// ${JSON.stringify(found)}\n${JSON.stringify({ packages: Object.fromEntries(packages) })}\n`
}

export const lockOf = (...rows: Row[]) => lockWith({}, ...rows)

// a fake `bun` whose `audit --json` prints the answer its folder's bun.lock carries; FAKE_503 answers each folder's first try with a 503, and a folder holding makeScratch's marker leaves a marked file beside the fake
export const fakeBun = (dir: string) => {
  writeFileSync(
    join(dir, "bun"),
    `#!/bin/sh
echo "$PWD $*" >> "${dir}/tries"
[ -f .safe-delete-scratch ] && : > "${dir}/marked"
if [ -n "$FAKE_503" ] && [ ! -f .tried ]; then : > .tried; echo "error: POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk - 503" >&2; exit 1; fi
sed -n 's|^// ||p' bun.lock
grep -q GHSA bun.lock && exit 1
exit 0
`,
  )
  chmodSync(join(dir, "bun"), 0o755)
  // a new executable's first run waits about 0.5s alone and past 3s beside the suite, so the fake takes that run here, outside every try's limit
  Bun.spawnSync([join(dir, "bun")], { cwd: dir, env: { PATH: "/usr/bin:/bin" } })
  rmSync(join(dir, "tries"))
}
