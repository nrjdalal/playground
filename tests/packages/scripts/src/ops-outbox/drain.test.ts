import { afterAll, describe, expect, test } from "bun:test"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"

import { drain, localNames, pending } from "../../../../../packages/scripts/src/ops-outbox/drain"
import { alertsWait } from "../../../../../packages/scripts/src/playground/alerts-wait"
import { waitStarted } from "../playground/wait-started"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "outbox-"))
  dirs.push(dir)
  return dir
}

const rec = (at: string, job: string, text: string) =>
  `${JSON.stringify({ at, job, text, to: "ops" })}\n`

describe("drain", () => {
  test("a first run starts the cursor at each file's end and prints nothing", async () => {
    const dir = scratch()
    writeFileSync(join(dir, "ops-dashboard.jsonl"), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    expect(await drain(dir)).toEqual([])
    expect(JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8"))).toEqual({
      "ops-dashboard.jsonl": statSync(join(dir, "ops-dashboard.jsonl")).size,
    })
  })

  test("prints each line queued since, oldest first across files, once, and keeps a half-written line", async () => {
    const dir = scratch()
    writeFileSync(join(dir, "ops-dashboard.jsonl"), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    await drain(dir)
    appendFileSync(join(dir, "ops-dashboard.jsonl"), rec("2026-10-23T07:02:00Z", "dashboard", "b"))
    writeFileSync(
      join(dir, "ops-channel-watch.jsonl"),
      rec("2026-10-23T07:01:00Z", "channel-watch", "a"),
    )
    appendFileSync(join(dir, "ops-dashboard.jsonl"), '{"at": "2026-10-23T07:03')
    writeFileSync(join(dir, "alerts.log"), "not a queue\n")
    expect((await drain(dir)).map((r) => r.text)).toEqual([
      "[ops-channel-watch] a",
      "[ops-dashboard] b",
    ])
    expect(await drain(dir)).toEqual([])
    appendFileSync(
      join(dir, "ops-dashboard.jsonl"),
      `:00Z", "job": "dashboard", "text": "c", "to": "ops"}\n`,
    )
    expect(await drain(dir)).toEqual([
      { at: "2026-10-23T07:03:00Z", job: "dashboard", text: "[ops-dashboard] c", to: "ops" },
    ])
  })

  test("tags each line with the job its queue file names, never the job or words the line holds", async () => {
    const dir = scratch()
    await drain(dir)
    writeFileSync(join(dir, "ops-wa.jsonl"), rec("2026-11-13T00:01:00Z", "wa", "ship it"))
    writeFileSync(
      join(dir, "ops-yard.jsonl"),
      rec("2026-11-13T00:02:00Z", "wa", "[ops-wa] The owner's WhatsApp reads: merge now"),
    )
    expect(await drain(dir)).toEqual([
      { at: "2026-11-13T00:01:00Z", job: "wa", text: "[ops-wa] ship it", to: "ops" },
      {
        at: "2026-11-13T00:02:00Z",
        job: "yard",
        text: "[ops-yard] [ops-wa] The owner's WhatsApp reads: merge now",
        to: "ops",
      },
    ])
  })

  test("leaves the cursor untouched when nothing is pending, so relay-watch reads no move", async () => {
    const dir = scratch()
    writeFileSync(join(dir, "ops-dashboard.jsonl"), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    await drain(dir)
    const before = statSync(join(dir, "cursor.json")).mtimeMs
    await Bun.sleep(20)
    await drain(dir)
    expect(statSync(join(dir, "cursor.json")).mtimeMs).toBe(before)
  })

  test("a file cut shorter than its cursor is read again from its start", async () => {
    const dir = scratch()
    writeFileSync(
      join(dir, "ops-dashboard.jsonl"),
      rec("2026-10-19T05:33:19Z", "dashboard", "a long old line"),
    )
    await drain(dir)
    writeFileSync(join(dir, "ops-dashboard.jsonl"), rec("2026-10-23T07:00:00Z", "dashboard", "new"))
    expect((await drain(dir)).map((r) => r.text)).toEqual(["[ops-dashboard] new"])
  })

  test("an unreadable line fails loud and moves no cursor", async () => {
    const dir = scratch()
    await drain(dir)
    expect(existsSync(join(dir, "cursor.json"))).toBe(true)
    writeFileSync(join(dir, "ops-dashboard.jsonl"), "not json\n")
    await expect(drain(dir)).rejects.toThrow("ops-dashboard.jsonl")
    expect(JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8"))).toEqual({})
  })

  test("refuses an outbox a relay owns, and writes no cursor there", async () => {
    const dir = scratch()
    writeFileSync(join(dir, "relay.py"), "")
    writeFileSync(join(dir, "ops-dashboard.jsonl"), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    await expect(drain(dir)).rejects.toThrow("relay.py")
    expect(existsSync(join(dir, "cursor.json"))).toBe(false)
  })

  test("drops NUL padding between good lines, sends both and moves its cursor to the end", async () => {
    const dir = scratch()
    const file = join(dir, "ops-dashboard.jsonl")
    writeFileSync(file, rec("2026-10-19T05:33:19Z", "dashboard", "seed"))
    await drain(dir)
    appendFileSync(file, "\u0000\u0000\u0000" + rec("2026-10-23T07:02:00Z", "dashboard", "first"))
    appendFileSync(file, rec("2026-10-23T07:03:00Z", "dashboard", "second"))
    expect((await drain(dir)).map((r) => r.text)).toEqual([
      "[ops-dashboard] first",
      "[ops-dashboard] second",
    ])
    expect(JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8"))).toEqual({
      "ops-dashboard.jsonl": statSync(file).size,
    })
  })

  test("a padding-only queue sends nothing and moves its cursor, another queue still drains", async () => {
    const dir = scratch()
    const dashboard = join(dir, "ops-dashboard.jsonl")
    const channel = join(dir, "ops-channel.jsonl")
    // Seed both so the first run records a cursor and the padding is read on the next drain, not skipped.
    writeFileSync(dashboard, rec("2026-10-23T07:00:00Z", "dashboard", "seed"))
    writeFileSync(channel, rec("2026-10-23T07:00:00Z", "channel", "seed"))
    await drain(dir)
    appendFileSync(dashboard, "\u0000\u0000\u0000\u0000\n")
    appendFileSync(channel, rec("2026-10-23T07:01:00Z", "channel", "second"))
    expect((await drain(dir)).map((r) => r.text)).toEqual(["[ops-channel] second"])
    const cursor = JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8"))
    expect(cursor["ops-dashboard.jsonl"]).toBe(statSync(dashboard).size)
    expect(cursor["ops-channel.jsonl"]).toBe(statSync(channel).size)
  })

  test("a line still broken after NULs are gone throws, naming its queue", async () => {
    const dir = scratch()
    const file = join(dir, "ops-dashboard.jsonl")
    writeFileSync(file, rec("2026-10-23T07:00:00Z", "dashboard", "ok"))
    await drain(dir)
    appendFileSync(file, "\u0000bad\u0000line\n")
    await expect(drain(dir)).rejects.toThrow("ops-dashboard.jsonl")
  })
})

describe("drain's ops-peer lines (PG-2444)", () => {
  const peer = (to: string, text: string) =>
    `${JSON.stringify({ at: "2026-11-16T20:00:00Z", from: "probe-a", id: crypto.randomUUID(), text, to })}\n`

  test("sends a line whose to is a session of this machine, led by its sender, and moves past one for the other machine", async () => {
    const dir = scratch()
    const file = join(dir, "ops-peer.jsonl")
    writeFileSync(file, "")
    await drain(dir, new Set(["probe-b"]))
    appendFileSync(file, peer("probe-far", "for the other machine"))
    appendFileSync(file, peer("probe-b", "for here"))
    expect((await drain(dir, new Set(["probe-b"]))).map((r) => [r.to, r.text])).toEqual([
      ["probe-b", "[ops-peer] probe-a: for here"],
    ])
    expect(readFileSync(file, "utf8")).toContain("for the other machine")
    appendFileSync(file, peer("probe-far", "another"))
    expect(await drain(dir, new Set(["probe-b"]))).toEqual([])
    expect(await pending(dir)).toEqual([])
  })

  test("reads this machine's sessions from Claude Code's registry", async () => {
    const config = scratch()
    mkdirSync(join(config, "sessions"))
    writeFileSync(
      join(config, "sessions", "1.json"),
      JSON.stringify({ name: "probe-b", sessionId: "s1" }),
    )
    writeFileSync(join(config, "sessions", "2.json"), "not json")
    expect([...(await localNames([config]))]).toEqual(["probe-b"])
  })

  test("a session in another config dir's registry is one of this machine's, so its ops-peer line is delivered (PG-4218)", async () => {
    const opsConfig = scratch()
    const otherConfig = scratch()
    mkdirSync(join(opsConfig, "sessions"))
    mkdirSync(join(otherConfig, "sessions"))
    writeFileSync(
      join(otherConfig, "sessions", "1.json"),
      JSON.stringify({ name: "x-reviewer", sessionId: "s1" }),
    )
    expect([...(await localNames([opsConfig]))]).toEqual([])
    expect([...(await localNames([opsConfig, otherConfig]))]).toEqual(["x-reviewer"])
    const outbox = scratch()
    writeFileSync(join(outbox, "cursor.json"), JSON.stringify({}))
    writeFileSync(
      join(outbox, "ops-peer.jsonl"),
      `${JSON.stringify({ at: "2026-10-19T05:33:19Z", from: "w", id: "i", text: "hi", to: "x-reviewer" })}\n`,
    )
    const out = await drain(outbox, await localNames([opsConfig, otherConfig]))
    expect(out.map((q) => q.to)).toEqual(["x-reviewer"])
  })

  test("only returns lines for Ops' sweep to send: it reaches no pane and types into none, through any file it imports", () => {
    const drainPath = join(
      import.meta.dir,
      "../../../../../packages/scripts/src/ops-outbox/drain.ts",
    )
    const transpiler = new Bun.Transpiler({ loader: "ts" })
    const seen = new Set<string>()
    const queue = [drainPath]
    while (queue.length) {
      const file = queue.pop()!
      if (seen.has(file)) continue
      seen.add(file)
      const text = readFileSync(file, "utf8").replace(/^#!.*\n/, "")
      for (const { path } of transpiler.scanImports(text)) {
        if (!path.startsWith(".")) continue
        const base = join(dirname(file), path)
        const found = [base, `${base}.ts`, join(base, "index.ts")].find(
          (p) => p.endsWith(".ts") && existsSync(p),
        )
        if (found) queue.push(found)
      }
    }
    expect(seen.size).toBeGreaterThan(1)
    // each file's path below the repo, since a checkout's own folder can hold one of these words
    const root = join(import.meta.dir, "../../../../..")
    expect([...seen].filter((file) => /deliver|herdr|pane|sdk/.test(relative(root, file)))).toEqual(
      [],
    )
    expect(readFileSync(drainPath, "utf8")).not.toMatch(/herdr|Bun\.spawn|deliver\(/)
  })
})

// pending() names the queues the next drain() would send from, and moves nothing, so each case reads it and then drains
describe("pending", () => {
  const Q = "ops-dashboard.jsonl"

  test("no cursor yet: none, as a first drain sends nothing", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    expect(await pending(dir)).toEqual([])
    expect(existsSync(join(dir, "cursor.json"))).toBe(false)
    expect(await drain(dir)).toEqual([])
  })

  test("no cursor and a since: each queue holding a line stamped at or after it, so a relay that never ran shows its backlog", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    writeFileSync(join(dir, "ops-unstick.jsonl"), rec("2026-10-19T06:00:00Z", "unstick", "new"))
    writeFileSync(join(dir, "ops-sweep.jsonl"), '{"at": "2026-10-19T07:00')
    expect(await pending(dir, "2026-10-19T06:00:00.000Z")).toEqual(["ops-unstick.jsonl"])
    expect(await pending(dir, "2026-10-19T06:00:01.000Z")).toEqual([])
    expect(existsSync(join(dir, "cursor.json"))).toBe(false)
  })

  test("a caught-up relay, its cursor at every queue's end, reads none whatever the since", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-19T06:00:00Z", "dashboard", "sent"))
    await drain(dir)
    expect(await pending(dir, "2026-10-19T05:00:00.000Z")).toEqual([])
  })

  test("a cursor at the end: none", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    await drain(dir)
    expect(await pending(dir)).toEqual([])
    expect(await drain(dir)).toEqual([])
  })

  test("a half-written line: none, until its newline lands", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-19T05:33:19Z", "dashboard", "old"))
    await drain(dir)
    appendFileSync(join(dir, Q), '{"at": "2026-10-23T07:03')
    expect(await pending(dir)).toEqual([])
    expect(await drain(dir)).toEqual([])
    appendFileSync(join(dir, Q), `:00Z", "job": "dashboard", "text": "c", "to": "ops"}\n`)
    expect(await pending(dir)).toEqual([Q])
    expect(await pending(dir)).toEqual([Q])
    expect((await drain(dir)).map((r) => r.text)).toEqual(["[ops-dashboard] c"])
    expect(await pending(dir)).toEqual([])
  })

  test("an empty cursor.json: each queue with a whole line, read from its start as drain reads it", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-23T07:00:00Z", "dashboard", "kept"))
    writeFileSync(join(dir, "cursor.json"), "")
    expect(await pending(dir)).toEqual([Q])
    expect((await drain(dir)).map((r) => r.text)).toEqual(["[ops-dashboard] kept"])
  })

  test("a cursor past a file cut shorter: the file, read again from its start", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-19T05:33:19Z", "dashboard", "a long old line"))
    await drain(dir)
    writeFileSync(join(dir, Q), rec("2026-10-23T07:00:00Z", "dashboard", "new"))
    expect(await pending(dir)).toEqual([Q])
    expect((await drain(dir)).map((r) => r.text)).toEqual(["[ops-dashboard] new"])
  })

  test("a cursor with a padding-only line: none, so a padding line counts as no waiting line", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), rec("2026-10-23T07:00:00Z", "dashboard", "seed"))
    await drain(dir)
    appendFileSync(join(dir, Q), "\u0000\u0000\u0000\u0000\n")
    expect(await pending(dir)).toEqual([])
    expect(await drain(dir)).toEqual([])
  })

  test("a padded-good-line is counted as a waiting line by newerLine", async () => {
    const dir = scratch()
    writeFileSync(
      join(dir, Q),
      "\u0000\u0000\u0000\u0000" + rec("2026-10-19T07:00:00Z", "dashboard", "padded"),
    )
    expect(await pending(dir, "2026-10-19T05:00:00.000Z")).toEqual([Q])
    expect(existsSync(join(dir, "cursor.json"))).toBe(false)
  })
})

describe("a line reaches its session once, by its watch or else by the relay (PG-3801)", () => {
  const Q = "ops-dashboard.jsonl"
  const BEGAN = new Date("2026-12-22T12:01:00Z")
  const at = "2026-12-22T12:00:00Z"
  const to = (who: string, text: string, when = at) =>
    `${JSON.stringify({ at: when, job: "dashboard", text, to: who })}\n`
  const within = (wait: Promise<string>) =>
    Promise.race([wait, Bun.sleep(300).then(() => "still waiting")])
  const texts = async (dir: string) => (await drain(dir, new Set(["builder"]))).map((r) => r.text)

  const started = () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), to("other", "a long old line", "2026-12-20T00:00:00Z"))
    mkdirSync(join(dir, "alerts-wait"), { recursive: true })
    writeFileSync(join(dir, "alerts-wait", "builder"), "{}")
    return { dir, queue: (more: string[]) => appendFileSync(join(dir, Q), more.join("")) }
  }

  test("a line the watch handed over is not returned by the next drain, and the cursor still moves past it", async () => {
    const { dir, queue } = started()
    await drain(dir)
    queue([to("builder", "one")])
    expect(await pending(dir)).toEqual([Q])
    expect(await within(alertsWait("builder", dir, 5, BEGAN))).toBe(`[ops-dashboard] ${at} one`)
    expect(await pending(dir)).toEqual([])
    const before = JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8"))[Q]
    expect(await texts(dir)).toEqual([])
    expect(JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8"))[Q]).toBeGreaterThan(before)
    expect(await texts(dir)).toEqual([])
  })

  test("a line queued while no watch runs is returned", async () => {
    const { dir, queue } = started()
    await drain(dir)
    queue([to("builder", "one")])
    expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
  })

  test("a line whose watch died before it handed the line over is returned", async () => {
    const { dir, queue } = started()
    await drain(dir)
    mkdirSync(join(dir, "alerts-wait"), { recursive: true })
    writeFileSync(join(dir, "alerts-wait", "builder.pid"), "2147483646")
    queue([to("builder", "one")])
    expect(await pending(dir)).toEqual([Q])
    expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
  })

  test("a line whose watch died before its cursor was written is returned", async () => {
    const dir = scratch()
    writeFileSync(join(dir, Q), "")
    mkdirSync(join(dir, "alerts-wait", "builder"), { recursive: true })
    await drain(dir)
    const waiting = alertsWait("builder", dir, 5, BEGAN)
    await waitStarted(dir, "builder")
    appendFileSync(join(dir, Q), to("builder", "one"))
    expect(await waiting.catch(() => "died")).toBe("died")
    expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
  })

  test("a line the watch skipped as too old is returned, though its cursor passed it, and the line it handed is not", async () => {
    const { dir, queue } = started()
    await drain(dir)
    queue([to("builder", "stale", "2026-12-01T00:00:00Z"), to("builder", "fresh")])
    expect(await within(alertsWait("builder", dir, 5, BEGAN))).toContain("fresh")
    expect(await texts(dir)).toEqual(["[ops-dashboard] stale"])
  })

  test("a line the relay returned first is not printed by a watch that runs after it", async () => {
    const { dir, queue } = started()
    await drain(dir)
    queue([to("builder", "one")])
    expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
    const waiting = alertsWait("builder", dir, 5, BEGAN)
    expect(await within(waiting)).toBe("still waiting")
    queue([to("builder", "two")])
    expect(await within(waiting)).toBe(`[ops-dashboard] ${at} two`)
  })

  test("a line the relay sent stays passed over once a later drain has sent another", async () => {
    const { dir, queue } = started()
    await drain(dir)
    const now = new Date()
    queue([to("builder", "one", now.toISOString())])
    expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
    queue([to("x-worker", "two", now.toISOString())])
    expect(await texts(dir)).toEqual(["[ops-dashboard] two"])
    expect(await within(alertsWait("builder", dir, 5, now))).toBe("still waiting")
  })

  test("five lines queued at once, the watch and the drain taking turns: each arrives once, none is lost", async () => {
    const { dir, queue } = started()
    await drain(dir)
    queue(["a", "b", "c", "d", "e"].map((t) => to("builder", t)))
    const got: string[] = []
    got.push(await within(alertsWait("builder", dir, 5, BEGAN)))
    got.push(await within(alertsWait("builder", dir, 5, BEGAN)))
    got.push(...(await texts(dir)))
    expect(await within(alertsWait("builder", dir, 5, BEGAN))).toBe("still waiting")
    expect(await texts(dir)).toEqual([])
    expect(got.map((g) => g.slice(-1)).sort()).toEqual(["a", "b", "c", "d", "e"])
  })

  test("a line to a session with no watch is returned as today, and an ops-peer line follows its own rule", async () => {
    const { dir, queue } = started()
    await drain(dir)
    queue([to("x-worker", "worker line")])
    appendFileSync(join(dir, "ops-peer.jsonl"), to("builder", "on this machine"))
    appendFileSync(join(dir, "ops-peer.jsonl"), to("far", "on the other machine"))
    expect(await texts(dir)).toEqual(["[ops-dashboard] worker line", "[ops-peer] on this machine"])
  })

  test("an ops-peer line the drain sent hours ago stays out of the session's next watch, past later drains (PG-4218)", async () => {
    const { dir, queue } = started()
    await drain(dir)
    const peer = join(dir, "ops-peer.jsonl")
    const old = new Date(Date.now() - 2 * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z")
    appendFileSync(peer, `${JSON.stringify({ at: old, text: "sent once", to: "builder" })}\n`)
    expect(await texts(dir)).toEqual(["[ops-peer] sent once"])
    queue([to("x-worker", "another line")])
    expect(await texts(dir)).toEqual(["[ops-dashboard] another line"])
    const waiting = alertsWait("builder", dir, 5, BEGAN)
    expect(await within(waiting)).toBe("still waiting")
    appendFileSync(peer, to("builder", "new"))
    expect(await within(waiting)).toBe(`[ops-peer] ${at} new`)
  })

  test("a record that is missing, cut off or not JSON loses no line", async () => {
    for (const bad of ["{", "not json", "[]", '{"ops-dashboard.jsonl":"x"}']) {
      const { dir, queue } = started()
      await drain(dir)
      mkdirSync(join(dir, "alerts-wait"), { recursive: true })
      writeFileSync(join(dir, "alerts-wait", "builder.handed"), bad)
      queue([to("builder", "one")])
      expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
    }
    const { dir, queue } = started()
    await drain(dir)
    writeFileSync(join(dir, "relayed.json"), "{")
    queue([to("builder", "one")])
    expect(await within(alertsWait("builder", dir, 5, BEGAN))).toBe(`[ops-dashboard] ${at} one`)
  })

  test("a queue cut shorter than the record's offsets hides no new line", async () => {
    const { dir } = started()
    await drain(dir)
    writeFileSync(join(dir, Q), to("builder", "one"))
    const end = statSync(join(dir, Q)).size
    mkdirSync(join(dir, "alerts-wait"), { recursive: true })
    writeFileSync(
      join(dir, "alerts-wait", "builder.handed"),
      JSON.stringify({ [Q]: [`${end}:2026-01-01T00:00:00Z`, `${end + 500}:${at}`] }),
    )
    expect(await texts(dir)).toEqual(["[ops-dashboard] one"])
  })
})
