import { isDeepStrictEqual } from "node:util"

import { canRun, GUARD_SETTING_KEYS, namesGuard } from "../../../settings/src/guard-keys"
// for its side effect: each job's old names, which resolveKey then reads
import "../../../settings/src/jobs"
import { resolveKey } from "../../../settings/src/settings"
import type { Gate } from "../pr-merge/gates"
import { cardRefusals, INBOX_ID, readItem, type InboxItem } from "../pr-merge/inbox-card"
import { gh, type Run } from "../pr-merge/merge"

// The owner gate: the kinds of change the owner alone accepts, as ownerAccepts holds them in the store.

// A file at one end of the PR: its git mode, and its text, but for a submodule's or a file's under proposed/.
type End = { mode: string; text?: string }
// A path whose file differs between the merge base and the head, null where it is absent; a rename is two. skill: for a skill's file, every path and text of its skill at both ends, since the store judges a skill whole.
export type Change = { after: End | null; before: End | null; path: string; skill?: string }
// The PR's changes, or why they could not be read, and the card its body names, or why that could not.
export type Owner = {
  body: string
  card?: InboxItem | string
  changes: Change[] | string
  dispatcher: string
}

// Pure: a path in the one spelling the gate compares, since a disk may serve several as one.
const folded = (path: string): string =>
  path
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toLowerCase()

// Pure: whether a path is a proposal's, which no session reads as accepted; by its exact name, so any other spelling is judged.
const isProposed = (path: string): boolean => path.startsWith("proposed/")

// Pure: the folder of the skill a path is in, folded.
const skillOf = (path: string): string | undefined => /^skills\/[^/]+\//.exec(folded(path))?.[0]

const valuesOf = (text: string | undefined): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(text ?? "{}")
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

// Pure: whether a key is one a guard or a job reads, by its current or an old name.
const guarded = (key: string): boolean => {
  const name = resolveKey(key) ?? key
  return name.startsWith("jobs.") || (GUARD_SETTING_KEYS as readonly string[]).includes(name)
}

// Pure: whether settings.json adds, drops or changes such a key; a text that is no JSON object counts as changed.
const settingsWait = (before: string | undefined, after: string | undefined): boolean => {
  const [was, is] = [valuesOf(before), valuesOf(after)]
  if (!was || !is) return true
  return [...new Set([...Object.keys(was), ...Object.keys(is)])].some(
    (key) => guarded(key) && !isDeepStrictEqual(was[key], is[key]),
  )
}

// Pure: whether one change waits for the owner.
const waits = ({ after, before, path, skill = "" }: Change): boolean => {
  const at = folded(path)
  if (isProposed(path)) return false
  if (/^(?:\.github|lists|scripts)\//.test(at)) return true
  // each name in its stricter form: in a skill only a plain text's own ending passes, elsewhere only a code ending asks
  const inSkill = at.startsWith("skills/")
  if ([before, after].some((end) => end && canRun(inSkill ? path : at, end, inSkill))) return true
  if (at === "settings.json") return settingsWait(before?.text, after?.text)
  return (
    /^(?:rules|skills)\//.test(at) &&
    namesGuard([path, before?.text ?? "", after?.text ?? "", skill].join("\n"))
  )
}

const LINE = /^Owner yes at ([0-9a-f]{40}): Inbox (\S+)$/

// Pure: each owner's yes the body names, on a line of its own: the head it was given at and the Inbox id.
const linesOf = (body: string): { id: string; sha: string }[] =>
  body.split(/\r?\n/).flatMap((line) => {
    const [, sha = "", id = ""] = LINE.exec(line.trim()) ?? []
    return INBOX_ID.test(id) ? [{ id, sha }] : []
  })

// Pure: the owner gate for PR n of repo at its head.
export function ownerGate({
  head,
  n,
  owner,
  repo,
}: {
  head: string
  n: number
  owner: Owner
  repo: string
}): Gate {
  const gate = (detail: string, ok = false): Gate => ({ detail, name: "owner", ok })
  if (typeof owner.changes === "string")
    return gate(`the PR's changes could not be read: ${owner.changes}`)
  const held = owner.changes.filter(waits).map((change) => change.path)
  if (held.length === 0) return gate("no change the owner alone accepts", true)
  const link = `https://github.com/${repo}/pull/${n}`
  const row = `Merge ${repo}#${n} as shown`
  const how = `have ${owner.dispatcher} post a decision with playground ask new whose text holds "${link} at ${head}" on one line, whose attachments hold the whole change (git diff origin/<default>...${head} > ${n}.diff) and whose approve row reads "${row}", then put "Owner yes at ${head}: Inbox <id>" on a line of the PR's body`
  const files = `${held.slice(0, 5).join(", ")}${held.length > 5 ? ` and ${held.length - 5} more` : ""}`
  const lines = linesOf(owner.body)
  const [line] = lines
  if (!line) return gate(`the owner alone accepts ${files}: ${how}`)
  if (lines.length > 1)
    return gate(`the body holds ${lines.length} "Owner yes at" lines: keep the one for this head`)
  if (line.sha !== head)
    return gate(
      `the owner's yes was given at ${line.sha.slice(0, 7)}, not the head ${head.slice(0, 7)}: ${how}`,
    )
  const at = `Inbox ${line.id}`
  const refusals = cardRefusals(at, owner.card ?? null, {
    dispatcher: owner.dispatcher,
    row,
    takes: (label) => label === row,
    unnamed: (item) =>
      (item.preview?.text ?? "")
        .split("\n")
        .some((text) => text.split(/[\s()<>]+/).includes(link) && text.includes(head))
        ? []
        : [`${at} names no ${link} with ${head} on one line of its text`],
    use: "a merge",
  })
  return refusals.length > 0
    ? gate(refusals.join("; "))
    : gate(`the owner approved it on ${at}`, true)
}

type Entry = { mode: string; path: string; sha: string }

// Every file of the repository at a commit; a tree GitHub cuts short throws, since a change could sit past the cut.
async function treeAt(run: Run, repo: string, sha: string): Promise<Map<string, Entry>> {
  const listed = await gh(run, [
    "api",
    `repos/${repo}/git/trees/${sha}?recursive=1`,
    "--jq",
    '{truncated}, (.tree[] | select(.type != "tree") | {mode, path, sha})',
  ])
  const [head, ...entries] = listed.split("\n").map((line) => JSON.parse(line) as object)
  if ((head as { truncated?: unknown }).truncated !== false)
    throw new Error(`GitHub cut the file list of ${repo} at ${sha.slice(0, 7)} short`)
  return new Map((entries as Entry[]).map((entry) => [entry.path, entry]))
}

// The files that differ between the merge base and the head, each pinned by its commit, with its text and its skill's; why, when any read fails.
export async function changesOf(
  run: Run,
  repo: string,
  base: string,
  head: string,
): Promise<Change[] | string> {
  try {
    const from = await gh(run, [
      "api",
      `repos/${repo}/compare/${encodeURIComponent(base)}...${head}`,
      "--jq",
      ".merge_base_commit.sha",
    ])
    if (!/^[0-9a-f]{40}$/.test(from)) throw new Error(`no merge base with ${base}`)
    const [was, is] = await Promise.all([treeAt(run, repo, from), treeAt(run, repo, head)])
    const texts = new Map<string, string>()
    const end = async (entry: Entry | undefined): Promise<End | null> => {
      if (!entry) return null
      const { mode, path, sha } = entry
      if (mode === "160000" || isProposed(path)) return { mode }
      const raw = "Accept: application/vnd.github.raw+json"
      const text =
        texts.get(sha) ?? (await gh(run, ["api", `repos/${repo}/git/blobs/${sha}`, "-H", raw]))
      texts.set(sha, text)
      return { mode, text }
    }
    const wholeOf = async (skill: string): Promise<string> => {
      const whole: string[] = []
      for (const entry of [...was.values(), ...is.values()])
        if (skillOf(entry.path) === skill) whole.push(entry.path, (await end(entry))?.text ?? "")
      return whole.join("\n")
    }
    const changes: Change[] = []
    for (const path of [...new Set([...was.keys(), ...is.keys()])].sort()) {
      const [before, after] = [was.get(path), is.get(path)]
      if (before?.sha === after?.sha && before?.mode === after?.mode) continue
      const skill = skillOf(path)
      changes.push({
        after: await end(after),
        before: await end(before),
        path,
        ...(skill && { skill: await wholeOf(skill) }),
      })
    }
    return changes
  } catch (error) {
    return (error as Error).message
  }
}

// What the owner gate reads for a PR: its changes, and the card its body names when a change waits.
export async function ownerOf(
  { base, body, head, repo }: { base: string; body: string; head: string; repo: string },
  { ask, dispatcher, run }: { ask: Run; dispatcher: string; run: Run },
): Promise<Owner> {
  const changes = await changesOf(run, repo, base, head)
  const [line] = linesOf(body)
  const card =
    line && typeof changes !== "string" && changes.some(waits)
      ? await readItem(ask, line.id)
      : undefined
  return { body, card, changes, dispatcher }
}
