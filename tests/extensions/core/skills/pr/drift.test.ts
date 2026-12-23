import { describe, expect, test } from "bun:test"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "../../../../..")
const SKILL = join(ROOT, "extensions/core/skills/pr")
const UPSTREAM = join(import.meta.dir, "upstream")

const TLDR =
  "## TL;DR\n\n- <a few short bullet points by the plain-words skill: what changes, and why>\n\n"
const LINKS =
  "\n\n## Links\n\n<tickets, issues it closes, docs, related PRs; a ship-now PR not titled fix( adds a line opening Owner ask: with the owner's Inbox #i id, PG issue or quoted words>"

// The skill is upstream's whole, with only a few blocks Playground added: a TL;DR on top of the template, the template's order rule, a Summary pointer and rule, a pointer under Evidence to the Before | After table, a What Matters block and section, an Evidence note the gates read with the table's form and rules, and a Links block at its end. Every edit beyond them is drift, and the pinned copy is upstream's at the commit upstream/SOURCE names, so the test needs no network.
const ORDER_RULE =
  "The body keeps this order, `## TL;DR` first and every measurement, table or before/after under Evidence, whatever a brief says; a brief names what Evidence shows, never the order.\n\n"
const SUMMARY_POINTER =
  "\n\n<first 2 to 4 plain sentences: the problem, what the PR changes, why it works; then the picture, see Summary below>"
const SUMMARY_RULE =
  "Every PR body, on any repo, opens its Summary with 2 to 4 plain sentences: the problem, what the PR changes, and why it works. The picture (a diff, a tree or pseudocode) follows, with its own one-line note when it needs one.\n\n"
const WHAT_MATTERS =
  "## What Matters\n\n<PRs that change code: the code-only link, then one dropdown per code file, see What Matters below>\n\n"
const WHAT_MATTERS_SECTION =
  "### What Matters\n\nOn a PR that changes code, show the real code change first. Open with the code-only link: the commit that holds the code alone in the PR's Files tab (`https://github.com/<owner>/<repo>/pull/<n>/files/<sha>`), or the range of code commits (`/pull/<n>/files/<sha1>..<sha2>`), with its file count and +/- total. If no commit holds the code alone, leave the link out and let the dropdowns stand alone. Then give one dropdown per code file, in this form:\n\n`````markdown\n<details><summary><code>PATH</code>&nbsp; $\\color{green}{\\textsf{+N}}$&nbsp; $\\color{red}{\\textsf{-N}}$</summary><p/>\n\n````diff\n<the file's real change, without its @@ lines>\n````\n\n</details>\n`````\n\nA script that fills it passes each value through a function, `.replace(p, () => v)`, since a string value reads `$&` (here in `$&nbsp;`) as the matched text.\n\nLeave out tests, docs and comment-only files. Refresh the section after each push that touches code.\n\n"
const ROW_POINTER =
  "\n\n<last in Evidence, on a PR with a shot or flow: the Before | After table, see Evidence below>"
const EVIDENCE =
  "\n\nA PR whose code reads live machine state (a model server, herdr, docker, a systemd unit, the usage files) also gives one read of that code on the live layout, as a read-only run, with its output, not only the injected stub."
const BEFORE_AFTER =
  '\n\nEvery PR with a shot or a flow, on any repo, ends its Evidence with a Before | After table: the text comes first (checks, measurements, tables of numbers), and the table is the section\'s last block. It is an HTML table, so each pair lines up top to top:\n\n````html\n<table>\n<tr><th width="50%" valign="top">Before</th><th width="50%" valign="top">After</th></tr>\n<tr><td colspan="2" valign="top"><b>what the flow shows</b></td></tr>\n<tr><td width="50%" valign="top">\n\nhttps://github.com/user-attachments/assets/before-video-id\n\n</td><td width="50%" valign="top">\n\nhttps://github.com/user-attachments/assets/after-video-id\n\n</td></tr>\n<tr><td colspan="2" valign="top"><b>both videos at 0:04, where the change shows</b></td></tr>\n<tr><td width="50%" valign="top"><img width="100%" src="before-frame-url"></td><td width="50%" valign="top"><img width="100%" src="after-frame-url"></td></tr>\n<tr><td colspan="2" valign="top"><b>what the shot shows</b></td></tr>\n<tr><td width="50%" valign="top"><img width="100%" src="before-image-url"></td><td width="50%" valign="top"><img width="100%" src="after-image-url"></td></tr>\n</table>\n````\n\n- One pair per shot or flow, each under a label row that names what it shows. Each video row comes first, then its still row (one frame from each video at the same timestamp, the frame where the change shows), then the screenshot rows.\n- Each before and after shot is its own pair: one page or state per row, large enough to read. One big image of several pages goes in only when the point is how they look side by side: as a row after the single ones, never in their place, its label saying why.\n- Every Before and After cell takes `width="50%" valign="top"` and every image `width="100%"`, so the columns are equal.\n- A video cell holds its direct asset link on its own line, a blank line on each side, so GitHub draws the player in the cell itself rather than a link to the comment that holds it.\n- Capture both sides of a pair at the same viewport, scroll position and crop; when one capture cannot serve both, retake both sides.\n- Crop each shot to the changed region at the viewport size, the same crop on both sides, each image under about 300 KB, since a full-page shot in a 50% cell is unreadable and heavy.\n- Attach each file with `gh pr comment --attach`, and copy its `https://github.com/user-attachments/assets/...` URL from that comment\'s body into the cell.\n- Check each pair by measuring its two boxes in a browser on the PR page, their tops and heights equal, rather than by reading the HTML.\n- A PR whose only evidence is its CI run leaves the table out.\n- Plan the Before | After table to 24 rows at most, a ceiling and no goal: show the pages that changed, and cover those that did not in one line of text. Its files go up in comments of about 8 each.\n- Stage the images and videos in `/tmp/<name>` before you attach them, since no-playground-leak refuses a comment whose attach paths sit under `~/.playground`.'

// The anchors the file splits on: the Summary fence, the Sections heading, the Summary section, the Evidence heading, its After line and section, the Evidence intro, and the Merge Danger fence, each appearing once so the file splits into exactly its known pieces.
const top = "```markdown\n## Summary"
const sections = "\n## Sections\n\n"
const summarySection = "\n### Summary\n\n"
const evidenceHeading = "<diagram, diff-sketch, or tree>\n\n## Evidence"
const after = "**After:** <screenshot/output/passing test run>"
const evidenceSection = "\n### Evidence\n"
const evidence = "Concrete evidence that the change works. Show a before and after."
const end = "<optional: potential ramifications of merge>\n```"
describe("the pr skill", () => {
  test("is upstream's SKILL.md with a TL;DR, an order rule, a Summary pointer and rule, a Before | After table, a What Matters block and section, an Evidence note and a Links block added, nothing else", async () => {
    const upstream = await Bun.file(join(UPSTREAM, "SKILL.md")).text()
    expect(upstream.split(top)).toHaveLength(2)
    expect(upstream.split(sections)).toHaveLength(2)
    expect(upstream.split(summarySection)).toHaveLength(2)
    expect(upstream.split(evidenceHeading)).toHaveLength(2)
    expect(upstream.split(after)).toHaveLength(2)
    expect(upstream.split(evidenceSection)).toHaveLength(2)
    expect(upstream.split(evidence)).toHaveLength(2)
    expect(upstream.split(end)).toHaveLength(2)
    const expected = upstream
      .replace(top, () => `\`\`\`markdown\n${TLDR}## Summary${SUMMARY_POINTER}`)
      .replace(sections, () => `${sections}${ORDER_RULE}`)
      .replace(summarySection, () => `${summarySection}${SUMMARY_RULE}`)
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
