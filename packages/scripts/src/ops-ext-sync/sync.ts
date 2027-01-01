import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  deriveRoot,
  extGit,
  extRepoOf,
  hideSecrets,
  loginOf,
  scopeDir,
  scopesIn,
  secretIn,
  Unread,
  unreadFiles,
  withLock,
} from "@packages/settings"
import { copyHold } from "@packages/settings/locked-copy"

import type { Run } from "../ops-tick/tick"
import { installOrgScripts } from "../playground/jobs"

// ext sync: each scope's clone in the extensions folder pulled with rebase from, then pushed to, its private repository, <login>/playground-<scope> unless ext.repos names another, once its files on disk and every commit the push sends pass the secrets scan (secretIn on each, and gitleaks over the history when installed). The root's derived files are rebuilt after, so what the pulls brought reaches sessions. It never creates a repository; playground ext init does.

// The repository a scope syncs with and the URL gh gives for it, or why it stays local, when GitHub itself says it finds none; any other failed look-up (no login, no network, a timeout) is thrown with the first line gh gives. A public one is refused, since a scope holds private prose.
export const remoteOf = async (
  run: Run,
  slug: string,
): Promise<{ url: string } | { local: string } | { refused: string }> => {
  const viewed = await run(
    ["gh", "repo", "view", slug, "--json", "visibility,url", "--jq", '.visibility + " " + .url'],
    120_000,
  )
  if (viewed.code !== 0) {
    if (viewed.out.includes("Could not resolve to a Repository"))
      return { local: `there is no ${slug}; playground ext init creates it` }
    const why = viewed.out.trim().split("\n", 1)[0] || `gh exited ${viewed.code}`
    throw new Error(`gh could not look up ${slug}: ${why}`)
  }
  const [visibility = "", url = ""] = viewed.out.trim().split(" ")
  if (visibility !== "PRIVATE")
    return {
      refused: `${slug} is ${visibility.toLowerCase()}, and a scope syncs only with a private repository`,
    }
  return { url }
}

// Which of a scope's files on disk hold something secret-shaped or cannot be read, by path and kind or reason, never the text.
export const secretsIn = (dir: string): string[] =>
  extGit(dir, ["ls-files", "-z"])
    .out.split("\0")
    .filter(Boolean)
    .flatMap((path) => {
      try {
        const kind = secretIn(readFileSync(join(dir, path), "utf8"))
        return kind ? [`${hideSecrets(path)} holds ${kind}`] : []
      } catch (error) {
        return [`${hideSecrets(path)} could not be read (${(error as NodeJS.ErrnoException).code})`]
      }
    })

type Tell = (line: string) => void
const MAIN = "refs/remotes/origin/main"

// What sha holds and base does not that looks like a secret, by place, kind and commit, never the text: each commit, file list and file, read one by one. A read that fails is thrown.
const secretsSince = (dir: string, sha: string, base: string): string[] => {
  const read = (...args: string[]) => {
    const { code, err, out } = extGit(dir, ["--no-replace-objects", ...args])
    if (code !== 0) throw new Error(`its history could not be checked: ${err.replace(/\s+/g, " ")}`)
    return out
  }
  const range = extGit(dir, ["rev-parse", "-q", "--verify", base]).code ? sha : `${base}..${sha}`
  const state = base === MAIN ? ", not pushed yet" : ""
  // oldest first, and each file list and file after the first commit that holds it
  const order = ["--reverse", "--topo-order", "--in-commit-order"]
  const objects = read("rev-list", "--objects", ...order, range)
    .split("\n")
    .filter(Boolean)
  const found = new Map<string, string>()
  let commit = ""
  for (const line of objects) {
    const object = line.split(" ", 1)[0]!
    const type = read("cat-file", "-t", object)
    if (type === "commit") commit = object.slice(0, 7)
    // by its type and not -p, which escapes some names in a file list
    const kind = secretIn(read("cat-file", type, object))
    if (!kind) continue
    const path = hideSecrets(line.slice(object.length + 1))
    if (type === "commit") found.set(object, `the message of commit ${commit} holds ${kind}`)
    else {
      const place = type === "tree" ? `a file name in ${path || "its top folder"}` : path
      const what = `${place} holds ${kind}`
      if (!found.has(what)) found.set(what, `${what}, in commit ${commit}${state}`)
    }
  }
  return [...found.values()]
}

// The same, a read that fails as its one line, so a push sends only what was read.
const heldSince = (dir: string, sha: string, base: string): string[] => {
  try {
    return secretsSince(dir, sha, base)
  } catch (error) {
    return [(error as Error).message]
  }
}

// One scope synced, as its line, or why not, thrown; what it found in the commits it brought in goes to tell.
const syncScope = async (
  data: string,
  scope: string,
  slug: string,
  run: Run,
  tell: Tell,
  named: boolean,
) => {
  const dir = scopeDir(data, scope)
  const found = secretsIn(dir)
  if (Bun.which("gitleaks", { PATH: process.env.PATH ?? "" })) {
    const scan = await run(["gitleaks", "git", dir, "--no-banner", "--redact"], 300_000)
    if (scan.code !== 0)
      found.push("gitleaks found a leak in its history (gitleaks git <folder> --redact names it)")
  }
  if (found.length) throw new Error(`${scope}: refused, nothing pushed: ${found.join("; ")}`)
  const where = await remoteOf(run, slug).catch((error: Error) => {
    throw new Error(`${scope}: ${error.message}`)
  })
  if ("refused" in where) throw new Error(`${scope}: refused: ${where.refused}`)
  if ("local" in where) {
    // origin is set once a look-up has found the repository, and stays when a fetch prunes its main
    if (extGit(dir, ["remote", "get-url", "origin"]).code === 0)
      throw new Error(
        `${scope}: gh finds no ${slug}, and this extension had a repository before: its login may have lost access`,
      )
    return `${scope} stays on this machine: ${where.local}`
  }
  if (extGit(dir, ["rev-parse", "-q", "--verify", "HEAD"]).code !== 0)
    return `${scope} has no commit yet, so nothing is pushed`
  const git = (...args: string[]) => {
    const done = extGit(dir, args)
    if (done.code !== 0) throw new Error(`${scope}: git ${args[0]} failed: ${done.err}`)
    return done.out
  }
  // as git resolves it for a push; a line never names one, since an address can hold a login
  const pushedTo = () => extGit(dir, ["remote", "get-url", "--push", "--all", "origin"]).out.trim()
  // every git write here, the fetch and the push included, runs under the one lock, which lifts this scope's folder of a locked root for it
  withLock(
    data,
    () => {
      if (pushedTo().includes("\n"))
        throw new Error(
          `${scope}: refused, nothing pushed: git gave more than one push address for ${slug}`,
        )
      if (extGit(dir, ["remote", "set-url", "origin", where.url]).code !== 0)
        git("remote", "add", "origin", where.url)
      if (extGit(dir, ["remote", "get-url", "origin"]).out.trim() !== where.url)
        throw new Error(
          `${scope}: refused, nothing pushed: git gave a different fetch address than GitHub's for ${slug}`,
        )
      git("fetch", "-q", "--prune", "origin")
      if (extGit(dir, ["rev-parse", "-q", "--verify", "origin/main"]).code !== 0) return
      // these commits are on GitHub already, so a find here stops nothing itself, while the checks before the push still can; when the rebase below fails, the next run names it again
      const came = heldSince(dir, MAIN, "HEAD")
      if (came.length)
        tell(`${scope}: found in what came from ${slug}, on GitHub already: ${came.join("; ")}`)
      // a rebase commits again, so a machine with no git identity (a fresh runner) takes writeFiles' committer, and one with its own keeps it
      const committer = Object.fromEntries(
        [
          ["user.name", "GIT_COMMITTER_NAME", "Playground"],
          ["user.email", "GIT_COMMITTER_EMAIL", "playground"],
        ]
          .filter(([key]) => extGit(dir, ["config", key!]).code !== 0)
          .map(([, name, value]) => [name!, value!]),
      )
      // two computers' locked copies never stop the scope: the one on GitHub stays, and this machine's own goes
      const firstCopy = [
        `core.attributesFile=${join(import.meta.dir, "rebase.gitattributes")}`,
        "merge.first-copy.driver=true",
      ].flatMap((config) => ["-c", config])
      if (extGit(dir, [...firstCopy, "rebase", "-q", "origin/main"], committer).code === 0) return
      extGit(dir, ["rebase", "--abort"])
      throw new Error(
        `${scope}: its commits do not rebase onto ${slug}'s; nothing pushed, so resolve it by hand in ${dir}`,
      )
    },
    { scopes: [scope] },
  )
  const { sent, waits } = withLock(
    data,
    () => {
      const sha = git("rev-parse", "HEAD")
      const held = heldSince(dir, sha, MAIN)
      if (pushedTo() !== where.url)
        held.push(`git gave a different push address than GitHub's for ${slug}`)
      if (held.length) throw new Error(`${scope}: refused, nothing pushed: ${held.join("; ")}`)
      // a copy that waits holds the scope back: a line of a run over every scope, and why a sync asked for by name failed
      const waits = copyHold(data, scope)
      if (!waits) git("push", "-q", "--no-follow-tags", "origin", `${sha}:refs/heads/main`)
      return { sent: sha, waits }
    },
    { scopes: [scope] },
  )
  if (waits) {
    const line = `${scope}: nothing pushed: ${waits}`
    if (named) throw new Error(line)
    return line
  }
  return `${scope} synced with ${slug} at ${git("rev-parse", "--short", sent)}`
}

// What a sync throws when a scope was refused or failed: each line of the run in its message, the problems first, and lines, those of the scopes that did sync.
export class SyncError extends Error {
  constructor(
    readonly lines: string[],
    problems: string[],
  ) {
    super(`ext sync: ${[...problems, ...lines].join("; ")}`)
  }
}

// Every scope's clone synced, or the one named; the lines it reports, and it throws naming each scope that was refused or failed, after syncing the rest, so the beat sends it to ops. What a scope's incoming commits hold goes to tell, or is one of the lines.
export async function syncExtensions({
  data,
  only,
  run,
  tell,
}: {
  data: string
  only?: string
  run: Run
  tell?: Tell
}): Promise<string[]> {
  const scopes = scopesIn(data).filter((scope) => !only || scope === only)
  if (!scopes.length) return [only ? `no ${only} scope to sync` : "no scope to sync yet"]
  const login = loginOf(data)
  const lines: string[] = []
  const problems: string[] = []
  for (const scope of scopes)
    try {
      const to: Tell = tell ?? ((line) => void lines.push(line))
      lines.push(await syncScope(data, scope, extRepoOf(data, login, scope), run, to, !!only))
    } catch (error) {
      problems.push((error as Error).message)
    }
  try {
    withLock(data, () => deriveRoot(data, login))
  } catch (error) {
    if (!(error instanceof Unread)) throw error
    // a beat's watch tells ops of the file, and one scope's sync answers for that scope alone, so there it is a line of the run and no failure of it
    if (tell || only) lines.push(...unreadFiles(data))
    else problems.push(...unreadFiles(data))
  }
  const installed = await installOrgScripts(data, (line) => problems.push(line))
  if (installed.length) lines.push(`installed under ops: ${installed.join(", ")}`)
  if (problems.length) throw new SyncError(lines, problems)
  return lines
}
