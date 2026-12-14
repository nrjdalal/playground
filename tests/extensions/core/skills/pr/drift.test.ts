import { describe, expect, test } from "bun:test"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "../../../../..")
const SKILL = join(ROOT, "extensions/core/skills/pr")
const UPSTREAM = join(import.meta.dir, "upstream")

const TLDR =
  "## TL;DR\n\n- <a few short bullet points by the plain-words skill: what changes, and why>\n\n"
const LINKS =
  "\n\n## Links\n\n<tickets, issues it closes, docs, related PRs; a ship-now PR not titled fix( adds a line opening Owner ask: with the owner's Inbox #i id, PG issue or quoted words>"

// The skill is upstream's whole, with only a few blocks Playground added: a TL;DR on top of the template, a Before | After table under its Summary with a pointer to it under Evidence, a What Matters block and section, an Evidence note the gates read with the table's rules, and a Links block at its end. Every edit beyond them is drift, and the pinned copy is upstream's at the commit upstream/SOURCE names, so the test needs no network.
const WHAT_MATTERS =
  "## What Matters\n\n<PRs that change code: the code-only link, then one dropdown per code file, see What Matters below>\n\n"
const WHAT_MATTERS_SECTION =
  "### What Matters\n\nOn a PR that changes code, show the real code change first. Open with the code-only link: the commit that holds the code alone in the PR's Files tab (`https://github.com/<owner>/<repo>/pull/<n>/files/<sha>`), or the range of code commits (`/pull/<n>/files/<sha1>..<sha2>`), with its file count and +/- total. If no commit holds the code alone, leave the link out and let the dropdowns stand alone. Then give one dropdown per code file, in this form:\n\n`````markdown\n<details><summary><code>PATH</code>&nbsp; $\\color{green}{\\textsf{+N}}$&nbsp; $\\color{red}{\\textsf{-N}}$</summary><p/>\n\n````diff\n<the file's real change, without its @@ lines>\n````\n\n</details>\n`````\n\nA script that fills it passes each value through a function, `.replace(p, () => v)`, since a string value reads `$&` (here in `$&nbsp;`) as the matched text.\n\nLeave out tests, docs and comment-only files. Refresh the section after each push that touches code.\n\n"
const TABLE =
  "| Before | After |\n| ------ | ----- |\n| ![before](<image url>) | ![after](<image url>) |\n| [before video](<video asset url>) | [after video](<video asset url>) |"
const ROW_POINTER =
  "\n  <each shot or flow: its row of the Before | After table under Summary, see Evidence below>"
const EVIDENCE =
  "\n\nA PR whose code reads live machine state (a model server, herdr, docker, a systemd unit, the usage files) also gives one read of that code on the live layout, as a read-only run, with its output, not only the injected stub."
const BEFORE_AFTER =
  "\n\nEvery PR, on any repo, shows its before and after as the `| Before | After |` table right under `## Summary`, one row per shot or flow: an image inline in its cell (`![before](url) | ![after](url)`), a video as its direct asset link, never only a link to the comment that holds it, and a run with no picture as its short output in inline code. Attach each file with `gh pr comment --attach` and copy its `https://github.com/user-attachments/assets/...` URL from that comment's body into the cell. A PR whose only evidence is its CI run leaves the table out."

// The anchors the file splits on: the Summary fence, the Evidence heading, its After line and section, the Evidence intro, and the Merge Danger fence, each appearing once so the file splits into exactly its known pieces.
const top = "```markdown\n## Summary"
const evidenceHeading = "<diagram, diff-sketch, or tree>\n\n## Evidence"
const after = "**After:** <screenshot/output/passing test run>"
const evidenceSection = "\n### Evidence\n"
const evidence = "Concrete evidence that the change works. Show a before and after."
const end = "<optional: potential ramifications of merge>\n```"
describe("the pr skill", () => {
  test("is upstream's SKILL.md with a TL;DR, a Before | After table, a What Matters block and section, an Evidence note and a Links block added, nothing else", async () => {
    const upstream = await Bun.file(join(UPSTREAM, "SKILL.md")).text()
    expect(upstream.split(top)).toHaveLength(2)
    expect(upstream.split(evidenceHeading)).toHaveLength(2)
    expect(upstream.split(after)).toHaveLength(2)
    expect(upstream.split(evidenceSection)).toHaveLength(2)
    expect(upstream.split(evidence)).toHaveLength(2)
    expect(upstream.split(end)).toHaveLength(2)
    const expected = upstream
      .replace(top, () => `\`\`\`markdown\n${TLDR}## Summary\n\n${TABLE}`)
      .replace(
        evidenceHeading,
        () => `<diagram, diff-sketch, or tree>\n\n${WHAT_MATTERS}## Evidence`,
      )
      .replace(after, () => `${after}${ROW_POINTER}`)
      .replace(evidenceSection, () => `\n${WHAT_MATTERS_SECTION}### Evidence\n`)
      .replace(evidence, () => `${evidence}${EVIDENCE}${BEFORE_AFTER}`)
      .replace(end, `<optional: potential ramifications of merge>${LINKS}\n\`\`\``)
    expect(await Bun.file(join(SKILL, "SKILL.md")).text()).toBe(expected)
  })

  test("keeps upstream's CREDITS.md byte for byte", async () => {
    expect(await Bun.file(join(SKILL, "CREDITS.md")).text()).toBe(
      await Bun.file(join(UPSTREAM, "CREDITS.md")).text(),
    )
  })

  test("its Links line holds no `#n` placeholder", async () => {
    const text = await Bun.file(join(SKILL, "SKILL.md")).text()
    expect(text).not.toMatch(/#n\b/)
  })
})
