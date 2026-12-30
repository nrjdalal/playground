import { describe, expect, test } from "bun:test"

import { previewCardRefusal } from "../../../../../../api/hono/src/lib/dashboard/preview-card"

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
      card(["Hold it"], { deny: "Merge #12 as shown" }),
      { from: "builder", kind: "update", preview: { outcome: "finding", text: TEXT }, title: "x" },
    ])
      expect(await started(input)).toEqual({ refused: null, runs: [] })
  })

  test("a card whose shape does not read starts no check, since its post refuses it", async () => {
    for (const input of [null, card(["Merge #12 as shown"], { colour: "red" })])
      expect(await started(input)).toEqual({ refused: null, runs: [] })
  })

  test("exit 0 posts, and a check that could not run refuses and says so", async () => {
    const input = card(["Merge #12 as shown"])
    const refusal = (code: number, out = "", err = "") =>
      previewCardRefusal(input, { root: "/repo", run: runWith(code, out, err) })
    expect(await refusal(0)).toBeNull()
    for (const said of [
      await refusal(1, "half a line", "first\nerror: no module"),
      await refusal(2),
    ])
      expect(said).toContain("the preview card check failed (exit ")
    expect(await refusal(1, "", "first\nerror: no module")).toContain("exit 1: error: no module")
    expect(await previewCardRefusal(input, { root: null, run: runWith(0) })).toBe(
      "this ask has no checkout to run the preview card check from",
    )
  })
})
