import { mkdir, rename, rmdir, stat } from "node:fs/promises"
import { dirname } from "node:path"

// The lease table, leases.json in the data folder's ops/ on the main machine: one row per lease, {resource, holder, mode, reason, from, until} in UTC ISO (PG-4095).
export const FILE = "leases.json"

export type Lease = {
  from: string
  holder: string
  mode: "exclusive" | "shared"
  reason: string
  resource: string
  until: string
}

// A resource is cpu:<machine> (run-slot's heavy runs), gpu:<machine> (anything that loads a model) or model:<machine>:<port> (a model server's sessions).
export const RESOURCE = /^(?:cpu|gpu):[A-Za-z0-9._-]+$|^model:[A-Za-z0-9._-]+:\d+$/

// The machine a resource sits on: the name between its kind and its port.
export const machineOf = (resource: string): string => resource.split(":")[1]!

// Pure: the rows still standing at <now>, which drops an expired row, so a stale lease ends on its own.
export const standing = (rows: Lease[], now: Date): Lease[] =>
  rows.filter((row) => Date.parse(row.until) > now.getTime())

// Pure: the standing rows a request clashes with: another holder's row on the same resource, any of them for an exclusive request and an exclusive one for a shared request.
export const clashes = (
  rows: Lease[],
  want: { holder: string; mode: Lease["mode"]; resource: string },
  now: Date,
): Lease[] =>
  standing(rows, now).filter(
    (row) =>
      row.resource === want.resource &&
      row.holder !== want.holder &&
      (want.mode === "exclusive" || row.mode === "exclusive"),
  )

const read = async (path: string): Promise<Lease[]> => {
  const text = await Bun.file(path)
    .text()
    .catch(() => "")
  if (!text.trim()) return []
  const rows = JSON.parse(text)
  if (!Array.isArray(rows)) throw new Error(`${path} is no list of leases`)
  return rows as Lease[]
}

const write = async (path: string, rows: Lease[]) => {
  const tmp = `${path}.${process.pid}.tmp`
  await Bun.write(tmp, `${JSON.stringify(rows, null, 2)}\n`)
  await rename(tmp, path)
}

// One writer at a time: a lock folder made by mkdir, taken over once it is 30 s old, since a writer that died holds it for no longer.
const locked = async <T>(path: string, fn: () => Promise<T>): Promise<T> => {
  await mkdir(dirname(path), { recursive: true })
  const lock = `${path}.lock`
  for (let tries = 0; ; tries++) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || tries > 700) throw error
      const made = (await stat(lock).catch(() => null))?.mtimeMs
      if (made !== undefined && (Date.now() - made > 30_000 || tries > 600))
        await rmdir(lock).catch(() => {})
      else await Bun.sleep(50)
    }
  }
  try {
    return await fn()
  } finally {
    await rmdir(lock).catch(() => {})
  }
}

export type Take = { ok: true; lease: Lease } | { held: Lease[]; ok: false }

// Takes <resource> for <holder> until <minutes> from <now>, or names the rows it clashes with and takes nothing; the holder's own row on the resource is renewed and keeps its start.
export const take = (
  path: string,
  want: { holder: string; minutes: number; mode: Lease["mode"]; reason: string; resource: string },
  now = new Date(),
): Promise<Take> =>
  locked(path, async () => {
    const rows = standing(await read(path), now)
    const held = clashes(rows, want, now)
    if (held.length) return { held, ok: false }
    const lease: Lease = {
      from:
        rows.find((row) => row.holder === want.holder && row.resource === want.resource)?.from ??
        now.toISOString(),
      holder: want.holder,
      mode: want.mode,
      reason: want.reason,
      resource: want.resource,
      until: new Date(now.getTime() + want.minutes * 60_000).toISOString(),
    }
    await write(path, [
      ...rows.filter((row) => !(row.holder === want.holder && row.resource === want.resource)),
      lease,
    ])
    return { lease, ok: true }
  })

// Gives back <holder>'s rows, all of them or the one on <resource>; says how many went.
export const release = (path: string, holder: string, resource?: string, now = new Date()) =>
  locked(path, async () => {
    const all = await read(path)
    const rows = standing(all, now)
    const kept = rows.filter(
      (row) => !(row.holder === holder && (!resource || row.resource === resource)),
    )
    if (kept.length !== all.length) await write(path, kept)
    return rows.length - kept.length
  })

export const list = async (path: string, now = new Date()): Promise<Lease[]> =>
  standing(await read(path), now)
