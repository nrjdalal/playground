import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  LINK_FILE,
  LINK_TTL_MS,
  linkUrl,
  mintLink,
  openLink,
  redirectPage,
  REMOTE_OPEN,
  takeLink,
} from "../../../../../api/hono/src/lib/tunnel-link"

const dir = mkdtempSync(join(tmpdir(), "tunnel-link-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

describe("the one-time sign-in link", () => {
  test("signs in once, then is refused", () => {
    const token = mintLink(dir)
    expect(takeLink(dir, token)).toBe(true)
    expect(takeLink(dir, token)).toBe(false)
  })

  test("is refused once expired, and stays refused", () => {
    const token = mintLink(dir, 1000)
    expect(takeLink(dir, token, 1000 + LINK_TTL_MS)).toBe(false)
    expect(takeLink(dir, token, 1001)).toBe(false)
  })

  test("keeps only its hash, owner-only, and a wrong token leaves it live", () => {
    const token = mintLink(dir)
    expect(readFileSync(join(dir, LINK_FILE), "utf8")).not.toContain(token)
    expect(statSync(join(dir, LINK_FILE)).mode & 0o777).toBe(0o600)
    expect(takeLink(dir, "x".repeat(43))).toBe(false)
    expect(takeLink(dir, token)).toBe(true)
  })

  test("a new link replaces the unused one", () => {
    const first = mintLink(dir)
    const second = mintLink(dir)
    expect(takeLink(dir, first)).toBe(false)
    expect(takeLink(dir, second)).toBe(true)
  })

  const url = linkUrl("https://spark.playground.localhost", "a".repeat(43))

  test("carries its token in the fragment, which no server is sent", () => {
    expect(new URL(url).search).toBe("")
    expect(new URL(url).hash).toBe(`#token=${"a".repeat(43)}`)
  })

  const opened = async (target: string | null, platform = "linux", heldMs = 60_000) => {
    const calls: { argv: string[]; page: string; file?: { mode: number; path: string } }[] = []
    const code = await openLink(url, target, {
      heldMs,
      platform,
      spawn: async (argv, stdin) => {
        const path = stdin === null ? argv.at(-1)! : undefined
        calls.push({
          argv,
          page: stdin ?? readFileSync(path!, "utf8"),
          ...(path && { file: { mode: statSync(path).mode & 0o777, path } }),
        })
        return 0
      },
    })
    expect(code).toBe(0)
    return calls[0]!
  }

  test("never puts the token in a process's arguments, on either machine", async () => {
    for (const call of [await opened("mac"), await opened(null)]) {
      expect(call.argv.join(" ")).not.toContain("a".repeat(43))
      expect(call.argv.join(" ")).not.toContain("token")
      expect(call.page).toContain(`location.replace("${url}")`)
    }
  })

  test("sends the page over ssh on stdin, into an owner-only file it then removes", async () => {
    const { argv } = await opened("mac")
    expect(argv.slice(0, -1)).toEqual([
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "--",
      "mac",
    ])
    expect(argv.at(-1)).toBe(
      'd=$(mktemp -d) && f="$d/sign-in.html" && (set -C; umask 077; cat > "$f") && open "$f"; s=$?; (sleep 30; rm -f "$f"; rmdir "$d") >/dev/null 2>&1 & exit $s',
    )
  })

  test("the far machine's command writes the page from stdin to an owner-only file and opens it", () => {
    const bin = mkdtempSync(join(dir, "bin-"))
    const seen = join(bin, "seen")
    writeFileSync(join(bin, "open"), `#!/bin/sh\nls -l "$1" > "${seen}"\ncat "$1" >> "${seen}"\n`, {
      mode: 0o755,
    })
    const ran = Bun.spawnSync(["sh", "-c", REMOTE_OPEN.replace("sleep 30", "sleep 0")], {
      env: { PATH: `${bin}:${process.env.PATH}`, TMPDIR: dir },
      stdin: new TextEncoder().encode(redirectPage(url)),
    })
    expect(ran.exitCode).toBe(0)
    expect(readFileSync(seen, "utf8")).toStartWith("-rw-------")
    expect(readFileSync(seen, "utf8")).toEndWith(redirectPage(url))
  })

  test("opens an owner-only file on this machine and removes it", async () => {
    const { argv, file } = await opened(null, "darwin", 0)
    expect(argv[0]).toBe("open")
    expect(file!.mode).toBe(0o600)
    await Bun.sleep(20)
    expect(existsSync(file!.path)).toBe(false)
  })

  test("opens nothing that is not a sign-in link", () => {
    for (const bad of [`${url}"</script>`, "https://evil.example/", url.replace("#", "?")]) {
      expect(() => redirectPage(bad)).toThrow("not a sign-in link")
    }
  })
})
