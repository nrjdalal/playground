import { describe, expect, test } from "bun:test"

import { readerOf } from "../../../../../packages/scripts/src/playground/send-reader"

describe("playground send knows who reads a line (PG-4218)", () => {
  const roster = [
    { machine: "me@192.0.2.2", name: "far-worker", status: "working" },
    { machine: "me@192.0.2.2", name: "gone-worker", status: "ended" },
    { kind: "probe", name: "ssh-probe", status: "working" },
    { kind: "worker", name: "down-worker", status: "working" },
  ]
  const known = {
    drains: true,
    here: new Set(["x-reviewer"]),
    roster,
    waits: false,
    wrote: false,
  }
  const far = { ...known, drains: false }
  const other = { reader: "its alerts-wait on the other machine prints it" }
  const unsure = { reader: expect.stringContaining("this machine does not know where it runs") }

  test("where Ops' drain runs, its sweep sends to a name in the registry", () => {
    expect(readerOf("x-reviewer", known)).toEqual({
      reader: "Ops' sweep sends it to this machine's session",
    })
  })

  test("where Ops' drain runs, a live row with a machine is on that machine, and a probe's with none queues as unknown", () => {
    expect(readerOf("far-worker", known)).toEqual({
      reader: "its alerts-wait on me@192.0.2.2 prints it",
    })
    expect(readerOf("ssh-probe", known)).toEqual(unsure)
  })

  test.each([
    ["nobody-worker", "no session named nobody-worker"],
    ["down-worker", "no session named down-worker"],
    ["gone-worker", "ended"],
  ])("where Ops' drain runs, %s is refused, naming why", (name, why) => {
    expect(readerOf(name, known)).toEqual({ error: expect.stringContaining(why) })
  })

  test("where no drain has run, a peer or a new machine, an unknown name queues and one that ended is refused", () => {
    expect(readerOf("lead", far)).toEqual(unsure)
    expect(readerOf("down-worker", far)).toEqual(unsure)
    expect(readerOf("gone-worker", far)).toEqual({ error: expect.stringContaining("ended") })
  })

  test("a name that wrote from the other machine is there, on either machine", () => {
    expect(readerOf("nobody-worker", { ...known, wrote: true })).toEqual(other)
    expect(readerOf("lead", { ...far, wrote: true })).toEqual(other)
  })

  test("where Ops' drain runs, a checker with no row queues as unknown, whether or not a row names another machine, and one whose row is of this machine is refused", () => {
    expect(readerOf("b7k2mq-reviewer", known)).toEqual(unsure)
    expect(readerOf("b7k2mq-tester", known)).toEqual(unsure)
    expect(readerOf("b7k2mq-reviewer", { ...known, roster: [] })).toEqual(unsure)
    const down = [...roster, { kind: "reviewer", name: "b7k2mq-reviewer", status: "working" }]
    expect(readerOf("b7k2mq-reviewer", { ...known, roster: down })).toEqual({
      error: expect.stringContaining("no session named b7k2mq-reviewer"),
    })
  })

  test("where no drain has run, a name in the registry queues while its alerts-wait is live, else is refused", () => {
    expect(readerOf("x-reviewer", { ...far, waits: true })).toEqual({
      reader: "its alerts-wait on this machine prints it",
    })
    expect(readerOf("x-reviewer", far)).toEqual({
      error: expect.stringContaining("with no alerts-wait"),
    })
  })
})
