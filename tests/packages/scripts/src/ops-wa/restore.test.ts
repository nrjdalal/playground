import { afterAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { restoreLink } from "../../../../../packages/scripts/src/ops-wa/restore"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const NOW = Date.parse("2026-12-01T05:00:00Z")

// a whatsapp/ folder of its own, with each auth folder given holding a creds.json that is registered or not
const folder = (auths: Record<string, boolean>, lockPid?: number) => {
  const dir = mkdtempSync(join(tmpdir(), "ops-wa-restore-"))
  dirs.push(dir)
  for (const [name, registered] of Object.entries(auths)) {
    mkdirSync(join(dir, name))
    writeFileSync(join(dir, name, "creds.json"), JSON.stringify({ name, registered }))
  }
  if (lockPid !== undefined) writeFileSync(join(dir, "lock"), String(lockPid))
  return dir
}
const credsOf = (dir: string, name: string) =>
  JSON.parse(readFileSync(join(dir, name, "creds.json"), "utf8")) as { name: string }
const none = () => false

describe("restoreLink", () => {
  test("puts the newest registered link back and sets the current one aside, deleting nothing", async () => {
    const dir = folder({
      auth: false,
      "auth.1000.old": true,
      "auth.2000.old": true,
      "auth.3000.old": false,
    })
    expect(await restoreLink(dir, NOW, none)).toEqual({
      aside: `auth.${NOW}.old`,
      restored: "auth.2000.old",
    })
    expect(credsOf(dir, "auth").name).toBe("auth.2000.old")
    expect(credsOf(dir, `auth.${NOW}.old`).name).toBe("auth")
    expect(readdirSync(dir).sort()).toEqual(
      ["auth", "auth.1000.old", "auth.3000.old", `auth.${NOW}.old`].sort(),
    )
  })

  test("clears the logged-out marker of the link it sets aside, and keeps it on a refusal", async () => {
    const dir = folder({ auth: false, "auth.1000.old": true })
    writeFileSync(join(dir, "logged-out"), "")
    expect(await restoreLink(dir, NOW, none)).toEqual({
      aside: `auth.${NOW}.old`,
      restored: "auth.1000.old",
    })
    expect(existsSync(join(dir, "logged-out"))).toBe(false)
    const held = folder({ auth: false, "auth.1000.old": true }, 4242)
    writeFileSync(join(held, "logged-out"), "")
    await restoreLink(held, NOW, (pid) => pid === 4242)
    expect(existsSync(join(held, "logged-out"))).toBe(true)
  })

  test("restores with no current link to set aside", async () => {
    const dir = folder({ "auth.1000.old": true })
    expect(await restoreLink(dir, NOW, none)).toEqual({ restored: "auth.1000.old" })
    expect(credsOf(dir, "auth").name).toBe("auth.1000.old")
  })

  test("refuses while a live ops-wa holds the lock, and moves nothing", async () => {
    const dir = folder({ auth: false, "auth.1000.old": true }, 4242)
    const answer = await restoreLink(dir, NOW, (pid) => pid === 4242)
    expect(answer).toEqual({ refusal: expect.stringContaining("pid 4242") })
    expect(credsOf(dir, "auth").name).toBe("auth")
  })

  test("goes on past a lock whose holder has gone", async () => {
    const dir = folder({ "auth.1000.old": true }, 4242)
    expect(await restoreLink(dir, NOW, none)).toEqual({ restored: "auth.1000.old" })
  })

  test("refuses with no set-aside link, saying why", async () => {
    const dir = folder({ auth: false })
    expect(await restoreLink(dir, NOW, none)).toEqual({
      refusal: expect.stringContaining("no set-aside link"),
    })
    expect(credsOf(dir, "auth").name).toBe("auth")
  })

  test("refuses when no set-aside link was registered with WhatsApp", async () => {
    const dir = folder({ auth: false, "auth.1000.old": false })
    expect(await restoreLink(dir, NOW, none)).toEqual({
      refusal: expect.stringContaining("registered"),
    })
    expect(credsOf(dir, "auth.1000.old").name).toBe("auth.1000.old")
  })
})
