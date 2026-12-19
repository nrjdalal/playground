// Prints an HTML page to PDF at the page's own @page size, through a plain CDP print, since agent-browser's pdf command prints US Letter whatever @page says (see references/HTML.md).
import { existsSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

const USAGE = "usage: bun pdf.ts <in.html> <out.pdf>"

const htmlIn = process.argv[2]
const outPdf = process.argv[3]
if (!htmlIn || !outPdf) {
  console.error(USAGE)
  process.exit(1)
}
const inFile = resolve(htmlIn)
if (!existsSync(inFile)) {
  console.error(`no input file: ${inFile}`)
  process.exit(1)
}

const session = "pdf"
const target = pathToFileURL(inFile).href

const run = async () => {
  // A stale session blocks a new open, so clear the one this script owns, then open the page.
  Bun.spawnSync(["agent-browser", "close", "--session", session], {
    stderr: "ignore",
    stdout: "ignore",
  })
  const opened = Bun.spawnSync(
    ["agent-browser", "open", target, "--session", session, "--headless"],
    { stderr: "pipe", stdout: "pipe", timeout: 60_000 },
  )
  if (opened.exitCode !== 0) {
    throw new Error(
      `agent-browser could not open the page: ${(opened.stderr?.toString() || "").replace(/\s+/g, " ").trim().slice(0, 200)}`,
    )
  }
  const cdp = Bun.spawnSync(["agent-browser", "get", "cdp-url", "--session", session], {
    stderr: "pipe",
    stdout: "pipe",
    timeout: 15_000,
  })
  if (cdp.exitCode !== 0) {
    throw new Error(
      `could not read the CDP url: ${(cdp.stderr?.toString() || "").replace(/\s+/g, " ").trim().slice(0, 200)}`,
    )
  }
  const ws = new WebSocket(normalizeWs(cdp.stdout.toString()))
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let nextId = 1
  const request = (method: string, params?: Record<string, unknown>) =>
    new Promise((res, rej) => {
      const id = nextId++
      pending.set(id, { resolve: res, reject: rej })
      ws.send(JSON.stringify(params ? { id, method, params } : { id, method }))
    })
  const wait = (method: string, timeoutMs: number) =>
    new Promise<void>((res) => {
      const waitFor = (ev: WebSocketMessageEvent) => {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "")
        if (msg.method === method) {
          ws.removeEventListener("message", waitFor)
          clearTimeout(timer)
          res()
        }
      }
      const timer = setTimeout(() => {
        ws.removeEventListener("message", waitFor)
        res()
      }, timeoutMs)
      ws.addEventListener("message", waitFor)
    })
  const onmessage = (ev: WebSocketMessageEvent) => {
    const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "")
    const waiter = pending.get(msg.id as number)
    if (!waiter) return
    pending.delete(msg.id as number)
    if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
    else waiter.resolve(msg.result)
  }
  try {
    await new Promise<void>((res, rej) => {
      ws.addEventListener("open", () => res())
      ws.addEventListener("error", () => rej(new Error("CDP socket error")))
    })
    ws.addEventListener("message", onmessage)
    // Let the page settle before printing, with a short fallback so a silent page still prints.
    await wait("Page.loadFired", 3_000)
    const targets = (await request("Target.getTargets")).targetInfos as {
      targetId: string
      url: string
    }[]
    const base = target.split("/").pop()
    const page =
      targets.find((t) => t.targetId && t.url === target) ??
      targets.find((t) => t.targetId && t.url && t.url.split("/").pop() === base)
    if (!page) {
      throw new Error(`page not found: ${target}`)
    }
    await request("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    })
    const result = (await request("Page.printToPDF", {
      preferCSSPageSize: true,
      printBackground: true,
    })) as { data: string }
    if (!result.data) {
      throw new Error("CDP returned no PDF data")
    }
    writeFileSync(resolve(outPdf), Buffer.from(result.data, "base64"))
  } finally {
    ws.close()
    for (const waiter of pending.values()) {
      waiter.reject(new Error("aborted"))
    }
    Bun.spawnSync(["agent-browser", "close", "--session", session], {
      stderr: "ignore",
      stdout: "ignore",
    })
  }
}

const normalizeWs = (raw: string) => {
  const url = raw.trim().replace(/\s+$/, "")
  if (url.startsWith("ws://") || url.startsWith("wss://")) return url
  const ws = url.replace(/^https?/, "ws")
  return ws.endsWith("/") ? ws : `${ws}/`
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
