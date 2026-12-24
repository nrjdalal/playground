import { expect, test } from "bun:test"

import { ghLoginSource } from "../../../../packages/scripts/src/gh-login"

// gh auth status --json hosts, as gh 2.104 prints it with no session bus
test("ghLoginSource names the active login's place, and null without a login or from a gh that prints no such list", () => {
  const hosts = (tokenSource: string) =>
    JSON.stringify({
      hosts: {
        "github.com": [
          { active: false, login: "other", tokenSource: "/home/me/.config/gh/other.yml" },
          { active: true, login: "me", state: "error", tokenSource },
        ],
      },
    })
  for (const source of ["default", "/home/me/.config/gh/hosts.yml"])
    expect(ghLoginSource(hosts(source))).toBe(source)
  for (const none of ['{"hosts":{}}', "unknown flag: --json", ""])
    expect(ghLoginSource(none)).toBeNull()
})
