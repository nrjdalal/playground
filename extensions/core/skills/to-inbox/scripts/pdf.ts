// Prints an HTML page to PDF at the page's own @page size, through a plain CDP print, since agent-browser's pdf command prints US Letter whatever @page says (see references/HTML.md).
import { existsSync } from "node:fs"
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

const session = `pdf-${process.pid}`
const target = pathToFileURL(inFile).href

const run = async () => {
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let nextId = 1
  let ws: WebSocket | undefined
  try {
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
    const socket = new WebSocket(cdp.stdout.toString().trim())
    ws = socket
    const request = (method: string, params?: Record<string, unknown>, sessionId?: string) =>
      new Promise((res, rej) => {
        const id = nextId++
        pending.set(id, { resolve: res, reject: rej })
        const msg = params ? { id, method, params } : { id, method }
        if (sessionId) {
          ;(msg as Record<string, unknown>).sessionId = sessionId
        }
        socket.send(JSON.stringify(msg))
      })
    const onmessage = (ev: MessageEvent) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "")
      const waiter = pending.get(msg.id as number)
      if (!waiter) return
      pending.delete(msg.id as number)
      if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
      else waiter.resolve(msg.result)
    }
    await new Promise<void>((res, rej) => {
      socket.addEventListener("open", () => res())
      socket.addEventListener("error", () => rej(new Error("CDP socket error")))
    })
    socket.addEventListener("message", onmessage)
    const { targetInfos } = (await request("Target.getTargets")) as {
      targetInfos: { targetId: string; url: string }[]
    }
    const page = targetInfos.find((t) => t.targetId && t.url === target)
    if (!page) {
      throw new Error(`page not found: ${target}`)
    }
    const { sessionId } = (await request("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    })) as { sessionId: string }
    const result = (await request(
      "Page.printToPDF",
      {
        preferCSSPageSize: true,
        printBackground: true,
      },
      sessionId,
    )) as { data: string }
    if (!result.data) {
      throw new Error("CDP returned no PDF data")
    }
    await Bun.write(resolve(outPdf), Buffer.from(result.data, "base64"))
  } finally {
    ws?.close()
    for (const waiter of pending.values()) {
      waiter.reject(new Error("aborted"))
    }
    Bun.spawnSync(["agent-browser", "close", "--session", session], {
      stderr: "ignore",
      stdout: "ignore",
    })
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
