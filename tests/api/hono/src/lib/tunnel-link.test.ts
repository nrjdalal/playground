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
  SESSION_OPEN,
  takeLink,
  TIMED_OUT,
} from "../../../../../api/hono/src/lib/tunnel-link"

const dir = mkdtempSync(join(tmpdir(), "tunnel-link-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

describe("the one-time sign-in link", () => {
  test("signs in once, then is refused", () => {
    const token = mintLink(dir)
    expect(takeLink(dir, token)).toBe(true)
    expect(takeLink(dir, token)).toBe(false)
  })

  test("is refused after 5 minutes, and stays refused", () => {
    expect(LINK_TTL_MS).toBe(300_000)
    expect(takeLink(dir, mintLink(dir, 1000), 300_999)).toBe(true)
    const token = mintLink(dir, 1000)
    expect(takeLink(dir, token, 301_000)).toBe(false)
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

  const url = linkUrl("http://spark.playground.localhost:13000", "a".repeat(43))

  test("carries its token in the fragment, which no server is sent", () => {
    expect(new URL(url).search).toBe("")
    expect(new URL(url).hash).toBe(`#token=${"a".repeat(43)}`)
  })

  const opened = async (
    target: string | null,
    platform = "linux",
    heldMs = 60_000,
    env: Record<string, string> = { DISPLAY: ":1" },
    answer = 0,
  ) => {
    const calls: { argv: string[]; page: string; file?: { mode: number; path: string } }[] = []
    const code = await openLink(url, target, {
      env,
      heldMs,
      platform,
      spawn: async (argv, stdin) => {
        const path = stdin === null ? argv.at(-1)! : undefined
        calls.push({
          argv,
          page: stdin ?? readFileSync(path!, "utf8"),
          ...(path && { file: { mode: statSync(path).mode & 0o777, path } }),
        })
        return answer
      },
      uid: 1000,
    })
    expect(code).toBe(answer)
    return calls[0]!
  }

  test("never puts the token in a process's arguments, on either machine", async () => {
    for (const call of [
      await opened("mac"),
      await opened(null),
      await opened(null, "linux", 60_000, {}),
    ]) {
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
    for (const [platform, opener] of [
      ["darwin", "open"],
      ["linux", "xdg-open"],
    ] as const) {
      const { argv, file } = await opened(null, platform, 0)
      expect(argv[0]).toBe(opener)
      expect(file!.mode).toBe(0o600)
      await Bun.sleep(20)
      expect(existsSync(file!.path)).toBe(false)
    }
  })

  test("on Linux, a process with a display of its own opens it itself", async () => {
    for (const env of [
      ["DISPLAY", ":1"],
      ["WAYLAND_DISPLAY", "wayland-0"],
    ].map((pair) => Object.fromEntries([pair]))) {
      const { argv, file } = await opened(null, "linux", 60_000, env, 3)
      expect(argv).toEqual(["xdg-open", file!.path])
    }
  })

  test("on Linux with no display of its own, the user's desktop session opens it, and its exit code is the answer", async () => {
    for (const answer of [0, 1, 127]) {
      const { argv, file } = await opened(null, "linux", 60_000, {}, answer)
      expect(argv).toEqual([
        "env",
        "XDG_RUNTIME_DIR=/run/user/1000",
        "systemd-run",
        "--user",
        "--quiet",
        "--collect",
        "--wait",
        "--property=KillMode=process",
        "--",
        "sh",
        "-c",
        SESSION_OPEN,
        "sh",
        file!.path,
      ])
      expect(file!.mode).toBe(0o600)
    }
  })

  test("an opener that goes on past the timeout has opened the link on Linux, and nowhere else", async () => {
    const child = Bun.spawn(["sleep", "5"], { timeout: 50 })
    expect(await child.exited).toBe(TIMED_OUT)
    const answer = (target: string | null, platform: string, env: Record<string, string>) =>
      openLink(url, target, { env, platform, spawn: async () => TIMED_OUT, uid: 1000 })
    expect(await answer(null, "linux", { DISPLAY: ":1" })).toBe(0)
    expect(await answer(null, "linux", {})).toBe(0)
    expect(await answer("mac", "linux", {})).toBe(TIMED_OUT)
    expect(await answer(null, "darwin", {})).toBe(TIMED_OUT)
  })

  test("a session with no display opens nothing and answers non-zero", () => {
    const bin = mkdtempSync(join(dir, "session-"))
    const seen = join(bin, "seen")
    writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\necho "$1" >> "${seen}"\n`, { mode: 0o755 })
    const ran = (env: Record<string, string>) =>
      Bun.spawnSync(["sh", "-c", SESSION_OPEN, "sh", "/a b"], {
        env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
      }).exitCode
    expect(ran({})).not.toBe(0)
    expect(existsSync(seen)).toBe(false)
    expect(ran({ DISPLAY: ":1" })).toBe(0)
    expect(ran({ WAYLAND_DISPLAY: "wayland-0" })).toBe(0)
    expect(readFileSync(seen, "utf8")).toBe("/a b\n/a b\n")
  })

  test("opens nothing that is not a sign-in link", () => {
    for (const bad of [`${url}"</script>`, "https://evil.example/", url.replace("#", "?")]) {
      expect(() => redirectPage(bad)).toThrow("not a sign-in link")
    }
  })
})
