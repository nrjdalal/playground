import { describe, expect, test } from "bun:test"

import { previewCardRefusal } from "../../../../../../api/hono/src/lib/dashboard/preview-card"
import { GH_LONG_MS } from "../../../../../../packages/scripts/src/gh-read"

const TEXT = "The new page.\n\n- https://github.com/acme/factory/pull/12 at 5740cea"
const card = (labels: string[], preview: object = {}) => ({
  from: "dispatcher",
  preview: { options: labels.map((label) => ({ label })), text: TEXT, type: "ask", ...preview },
  title: "Merge the new page?",
})
const runs: string[][] = []
const runWith =
  (code: number, out = "", err = "") =>
  async (argv: string[]) => {
    runs.push(argv)
    return { code, err, out }
  }
const started = async (input: unknown) => {
  runs.length = 0
  const refused = await previewCardRefusal(input, { root: "/repo", run: runWith(2, "not ready") })
  return { refused, runs: [...runs] }
}

describe("previewCardRefusal", () => {
  test("hands a merge row's card to the check as a child of this bun, its text then each go row", async () => {
    const child = [
      process.execPath,
      "--no-env-file",
      "/repo/packages/scripts/src/pr-merge/card-ready.ts",
      TEXT,
    ]
    for (const rows of [
      ["Merge #12 as shown"],
      ["Merge #12 as shown (Recommended)"],
      ["Merge #12, #13 as shown", "Merge #12 as shown"],
    ])
      expect(await started(card(rows))).toEqual({
        refused: "not ready",
        runs: [[...child, ...rows]],
      })
    // an ask may label its one go row in approve, which the merge gate reads too
    expect(
      await started({
        ...card([]),
        preview: { approve: "Merge #12 as shown", text: TEXT, type: "ask" },
      }),
    ).toEqual({ refused: "not ready", runs: [[...child, "Merge #12 as shown"]] })
  })

  test("any other row starts no check, another repo's card and a no-go row included", async () => {
    for (const input of [
      card(["Merge #39, then #37 when its checks are green"]),
      card(["Merge acme/app#12 as shown"]),
      card(["Keep the page as shown"]),
      card(["Do not Merge #12 as shown"]),
      card(["Hold it"], { deny: "Merge #12 as shown" }),
      { from: "builder", kind: "update", preview: { outcome: "finding", text: TEXT }, title: "x" },
    ])
      expect(await started(input)).toEqual({ refused: null, runs: [] })
  })

  test("a card whose shape does not read starts no check, since its post refuses it", async () => {
    for (const input of [null, card(["Merge #12 as shown"], { colour: "red" })])
      expect(await started(input)).toEqual({ refused: null, runs: [] })
  })

  test("the check gets longer than gh's own limit and a login read, so a gh that hangs is refused in its own words", async () => {
    let limit = 0
    await previewCardRefusal(card(["Merge #12 as shown"]), {
      root: "/repo",
      run: async (_argv, timeout = 0) => {
        limit = timeout
        return { code: 0, err: "", out: "" }
      },
    })
    expect(limit).toBeGreaterThan(GH_LONG_MS + 10_000)
  })

  test("exit 0 posts, and a check that could not run refuses and says so", async () => {
    const input = card(["Merge #12 as shown"])
    const refusal = (code: number, out = "", err = "") =>
      previewCardRefusal(input, { root: "/repo", run: runWith(code, out, err) })
    expect(await refusal(0)).toBeNull()
    for (const said of [await refusal(1, "half a line", "error: no module"), await refusal(2)])
      expect(said).toContain("the preview card check failed (exit ")
    // a child that throws prints its source line, the error, its stack, then Bun's version
    for (const error of ["error: the settings do not parse", "TypeError: x is not a function"])
      expect(
        await refusal(
          1,
          "",
          `1 | throw new Error("error: quoted")\n    ^\n${error}\n      at f (x.ts:1:1)\n\nBun v1.5.0`,
        ),
      ).toContain(`(exit 1: ${error})`)
    expect(await previewCardRefusal(input, { root: null, run: runWith(0) })).toBe(
      "this ask has no checkout to run the preview card check from",
    )
  })
})
