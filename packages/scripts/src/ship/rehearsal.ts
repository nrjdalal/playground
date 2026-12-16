// ship:rehearsal new|clear <dir>: the invitee rehearsal's scratch folder, made by makeScratch in the caller's temp folder and removed whole by removeScratch, past the trash's cap of 5,000 files or 2 GB, since a rehearsal's folder holds about 140,000 entries.
import { lstatSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { makeScratch, MARKER, removeScratch } from "@packages/safe-delete"

import { tempFolders } from "../ops-tick/nightly-clean"

// The name every rehearsal folder starts with, which nightly-clean's backstop also reads.
export const REHEARSAL_PREFIX = "ops-r"

// A new rehearsal folder directly in tmp, holding makeScratch's marker.
export const newRehearsal = (tmp = tmpdir()): string => makeScratch(REHEARSAL_PREFIX, tmp)

// Removes a folder newRehearsal made directly in tmp: null once removed, else why not.
export function clearRehearsal(dir: string, tmp = tmpdir()): string | null {
  if (!basename(dir).startsWith(REHEARSAL_PREFIX))
    return `${dir} is not a rehearsal folder: its name does not start with ${REHEARSAL_PREFIX}`
  return removeScratch(dir, tmp)
}

// Why a folder is not a box newRehearsal made, each failing part named, or null when it is one: its name starts with REHEARSAL_PREFIX, it holds makeScratch's marker, and it sits directly in one of the temp folders nightly-clean's backstop reads, so ship:merge takes a PASS only from a box Clear and the backstop can remove.
export function rehearsalBoxRefusal(dir: string, temps: string[] = tempFolders()): string | null {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return "it is not a folder"
  const parts: string[] = []
  if (!basename(dir).startsWith(REHEARSAL_PREFIX))
    parts.push(`its name does not start with ${REHEARSAL_PREFIX}`)
  if (!lstatSync(join(dir, MARKER), { throwIfNoEntry: false })?.isFile())
    parts.push(`it holds no ${MARKER} marker`)
  const parent = realpathSync(dirname(dir))
  if (!temps.some((tmp) => realpathSync(tmp) === parent))
    parts.push(
      `its folder ${parent} is not a temp folder ship:rehearsal new uses (tempFolders() in ops-tick/nightly-clean.ts)`,
    )
  return parts.length ? parts.join("; ") : null
}

if (import.meta.main) {
  const [verb, dir] = process.argv.slice(2)
  if (verb === "new" && !dir) console.log(newRehearsal())
  else if (verb === "clear" && dir) {
    const refused = clearRehearsal(dir)
    if (refused) {
      console.error(`ship:rehearsal: kept ${refused}`)
      process.exit(1)
    }
    console.log(`ship:rehearsal: removed ${dir}`)
  } else {
    console.error("usage: bun run ship:rehearsal new | bun run ship:rehearsal clear <dir>")
    process.exit(1)
  }
}
