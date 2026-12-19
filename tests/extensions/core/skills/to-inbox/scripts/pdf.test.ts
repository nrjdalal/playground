import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateSync } from "node:zlib"

// pdf.ts lives at extensions/core/skills/to-inbox/scripts/; this test at tests/ alongside it, six folders deep, so the repo root is six levels up.
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, "..", "..", "..", "..", "..", "..")
const SCRIPT = join(ROOT, "extensions", "core", "skills", "to-inbox", "scripts", "pdf.ts")

// pdf.ts prints through CDP's Page.printToPDF, so the browser must launch. Launch it once at load, and when it will not, register a skip that names the reason, so the checked run (Chrome available) shows the page size and a browser-less run stays green.
const browserReason = async () => {
  if (!Bun.which("agent-browser")) {
    return "agent-browser is not on this machine, so pdf.ts cannot print here"
  }
  const open = Bun.spawnSync(
    ["agent-browser", "open", "--headless", "--session", "pdf-probe-4023", "about:blank"],
    { cwd: ROOT, timeout: 45_000, stderr: "pipe", stdout: "pipe" },
  )
  Bun.spawnSync(["agent-browser", "close", "--session", "pdf-probe-4023"], {
    cwd: ROOT,
    timeout: 15_000,
    stderr: "ignore",
    stdout: "ignore",
  })
  if (open.exitCode !== 0) {
    return `agent-browser could not launch a browser: ${(open.stderr?.toString() || "").replace(/\s+/g, " ").trim().slice(0, 100)}`
  }
  return undefined
}

const NAME = "pdf prints a 13.333in x 7.5in page at 960 by 540 points"

// A page's MediaBox is [x0 y0 x1 y1]; the width and height are the differences. The bytes are Flate-compressed, so inflate every stream before the search.
const mediaBoxDimensions = (pdf: Uint8Array): { width: number; height: number } | null => {
  const raw = Buffer.from(pdf).toString("latin1")
  let decoded = raw
  const streamRe = /stream[\r\n]([\s\S]*?)endstream/g
  let match: RegExpExecArray | null
  while ((match = streamRe.exec(raw))) {
    try {
      decoded += "\n" + inflateSync(Buffer.from(match[1], "latin1")).toString("latin1")
    } catch {
      // An uncompressed stream is already in raw; a compressed one is inflated above.
    }
  }
  const box = decoded.match(/\/MediaBox\s*\[([^\]]+)\]/)
  if (!box) return null
  const nums = box[1]
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n))
  if (nums.length < 4) return null
  return { width: nums[2] - nums[0], height: nums[3] - nums[1] }
}

const run = async () => {
  const dir = mkdtempSync(join(tmpdir(), "pdf-4023-"))
  try {
    const html = join(dir, "page.html")
    const out = join(dir, "out.pdf")
    await Bun.write(
      html,
      `<!doctype html><html><head><meta charset="utf-8"><style>@page { size: 13.333in 7.5in }</style></head><body><h1>PG-4023</h1></body></html>`,
    )
    const res = Bun.spawnSync(["bun", SCRIPT, html, out], {
      cwd: ROOT,
      stderr: "pipe",
      stdout: "pipe",
    })
    if (res.exitCode !== 0) {
      throw new Error(`pdf.ts failed: ${res.stderr.toString().trim() || "non-zero exit"}`)
    }
    if (!existsSync(out)) {
      throw new Error(`pdf.ts exited 0 but wrote no file to ${out}`)
    }
    const dim = mediaBoxDimensions(readFileSync(out))
    if (!dim) {
      throw new Error("could not read a /MediaBox from the printed PDF")
    }
    // 13.333in is 959.976pt, 7.5in is 540pt; the 1.5pt room covers Chrome's rounding, and US Letter (612 by 792) stays far off.
    expect(Math.abs(dim.width - 960)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(dim.height - 540)).toBeLessThanOrEqual(1.5)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
}

// Skip with its reason when the browser will not launch, so the suite stays green and the checked run shows the page size.
browserReason().then((reason) => {
  if (reason) {
    test.skip(`${NAME} (${reason})`)
  } else {
    test(NAME, run, { timeout: 120_000 })
  }
})
