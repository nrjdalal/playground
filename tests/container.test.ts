import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

import { testContainerName } from "./container"

const ROOT = join(import.meta.dir, "..")

// On Linux each box has a pid view of its own, so a test's own pid is the same small number in every run at once, and a second run's docker run of the same name fails (#2608)
test("a test container's name reads playground-test-<suite>-<pid>, the sandbox runner's host pid last (#1480, #2608)", () => {
  expect(process.env.TEST_SANDBOX_OUTER_PID).toMatch(/^\d+$/)
  expect(testContainerName("ask")).toBe(`playground-test-ask-${process.env.TEST_SANDBOX_OUTER_PID}`)
  expect(testContainerName("dashboard-ingest")).toMatch(/^playground-test-[a-z0-9-]+-\d+$/)
})

test("a run with no sandbox runner's pid names its container by its own pid (#2608)", () => {
  const outer = process.env.TEST_SANDBOX_OUTER_PID
  delete process.env.TEST_SANDBOX_OUTER_PID
  try {
    expect(testContainerName("ask")).toBe(`playground-test-ask-${process.pid}`)
  } finally {
    if (outer !== undefined) process.env.TEST_SANDBOX_OUTER_PID = outer
  }
})

// One run names every file's container by the same runner pid, so two files sharing a suite would start the same name; this file names suites only to test the helper and starts none
test("each suite a container name is built from belongs to one test file (#2608)", () => {
  const CALL = new RegExp(`${"testContainerName"}\\("([a-z0-9-]+)"\\)`, "g")
  const owners = new Map<string, Set<string>>()
  for (const file of walk(join(ROOT, "tests"))) {
    if (file === join(import.meta.dir, "container.test.ts")) continue
    for (const m of readFileSync(file, "utf8").matchAll(CALL))
      owners.set(m[1]!, (owners.get(m[1]!) ?? new Set()).add(relative(ROOT, file)))
  }
  expect(owners.size).toBeGreaterThan(0)
  expect([...owners].filter(([, files]) => files.size > 1).map(([suite]) => suite)).toEqual([])
})

// The matcher reads docker and run from parts, so this file's own text never holds the argv start the scan below looks for.
const START = new RegExp(`"${"docker"}"\\s*,\\s*"${"run"}",`, "g")
// A start is an argv handed to a spawn call; a bare array in a fixture table holds no opener and starts nothing.
const OPENER = /spawn(?:Sync)?\(\s*\[?\s*$/
// A fixture that passes an argv to a spawn yet starts nothing marks itself this way on a line above, naming why.
const NOT_A_START = "not a container start:"

const walk = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else out.push(path)
  }
  return out
}

test("every docker run a test starts names its container playground-test-<suite>-<pid> (#1480)", () => {
  const unnamed: string[] = []
  for (const file of walk(join(ROOT, "tests"))) {
    const text = readFileSync(file, "utf8")
    for (const m of text.matchAll(START)) {
      const upto = text.slice(0, m.index!)
      const lines = upto.split("\n")
      const lineStart = upto.lastIndexOf("\n") + 1
      const window = [...lines.slice(-5), upto.slice(lineStart)].join("\n")
      if (!OPENER.test(window)) continue
      if (window.includes(NOT_A_START)) continue
      const raw = text.slice(m.index!, m.index! + 2000).split(/\]\s*[),]/)[0] ?? ""
      const argv: string[] = raw.match(/"([^"\\]|\\.)*"/g) ?? []
      const at = argv.indexOf(`"${"--name"}"`)
      // the name arrives as the helper's call or as the literal it returns, and only once, since docker keeps a start's last --name
      const names = argv.filter((word) => word.startsWith(`"${"--name"}`)).length
      const named =
        at !== -1 &&
        names === 1 &&
        (/^"playground-test-[a-z0-9-]+-\d+"$/.test(argv[at + 1] ?? "") ||
          new RegExp(`${"testContainerName"}\\("[a-z0-9-]+"\\)`).test(raw))
      if (!named) unnamed.push(`${relative(ROOT, file)}:${lines.length}`)
    }
  }
  expect(unnamed).toEqual([])
})
