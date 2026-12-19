import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateSync } from "node:zlib"

// pdf.ts lives at extensions/core/skills/to-inbox/scripts/; this test at tests/ alongside it, six folders deep, so the repo root is six levels up.
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, "..", "..", "..", "..", "..", "..")
const SCRIPT = join(ROOT, "extensions", "core", "skills", "to-inbox", "scripts", "pdf.ts")

// pdf.ts prints through CDP's Page.printToPDF, so the browser must expose that domain. Launch the browser once at load, probe Page, and when it will not start or Page is missing, register a skip that names the reason, so the checked run (browser and Page available) shows the page size.
const browserReason = async () => {
  const open = Bun.spawnSync(
    ["agent-browser", "open", "--headless", "--session", "pdf-probe-4023", "about:blank"],
    { cwd: ROOT, timeout: 45_000, stderr: "pipe", stdout: "pipe" },
  )
  const cdp = Bun.spawnSync(["agent-browser", "get", "cdp-url", "--session", "pdf-probe-4023"], {
    cwd: ROOT,
    timeout: 15_000,
    stderr: "pipe",
    stdout: "pipe",
  })
  const cdpUrl = cdp.exitCode === 0 ? cdp.stdout.toString().trim() : ""
  const pageMissing = await pageOk(cdpUrl)
  Bun.spawnSync(["agent-browser", "close", "--session", "pdf-probe-4023"], {
    cwd: ROOT,
    timeout: 15_000,
    stderr: "pipe",
    stdout: "pipe",
  })
  if (open.exitCode !== 0) {
    return `agent-browser could not launch a browser: ${(open.stderr?.toString() || "").replace(/\s+/g, " ").trim().slice(0, 100)}`
  }
  return pageMissing
}

// pageOk connects a browser's CDP url and asks for a print; a browser that exposes only Target returns an error, so it cannot print even though it launches.
const pageOk = async (cdpUrl: string): Promise<string | undefined> => {
  if (!cdpUrl.startsWith("ws://") && !cdpUrl.startsWith("wss://")) {
    return `agent-browser did not return a CDP url: ${(cdpUrl || "empty").replace(/\s+/g, " ").trim().slice(0, 100)}`
  }
  const ws = new WebSocket(cdpUrl)
  const reply = await new Promise<{ ok: boolean; error?: string }>((res) => {
    const timer = setTimeout(() => res({ ok: false, error: "no reply" }), 5_000)
    ws.addEventListener("open", () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Page.printToPDF",
          params: { preferCSSPageSize: true, printBackground: true },
        }),
      ),
    )
    ws.addEventListener("message", (ev: MessageEvent) => {
      clearTimeout(timer)
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "{}")
      res(
        msg.error
          ? { ok: false, error: String(msg.error.message || JSON.stringify(msg.error)) }
          : { ok: true },
      )
    })
  })
  ws.close()
  return reply.ok
    ? undefined
    : `browser does not expose the CDP Page domain, so pdf.ts cannot print here: ${reply.error}`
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
  // Red first: pdf.ts is not built until the worker ships it, so the run fails here.
  if (!existsSync(SCRIPT)) {
    throw new Error(`pdf.ts not built: ${SCRIPT}`)
  }
  const dir = mkdtempSync(join(tmpdir(), "pdf-4023-"))
  try {
    const html = join(dir, "page.html")
    const out = join(dir, "out.pdf")
    writeFileSync(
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

// Skip with its reason when the browser will not launch, or Page is missing, so the suite stays green and the checked run shows the page size.
browserReason().then((reason) => {
  if (reason) {
    test.skip(`${NAME} (${reason})`)
  } else {
    test(NAME, run)
  }
})
