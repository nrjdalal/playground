// The preview gate: a visible web change merges only on the owner's yes to its shots, read from the Inbox card the body names, or on a tester's PASS at the head saying that nothing looks different.

import type { Gate, PrFacts, Verdict } from "./gates"
import { cardRefusals, INBOX_ID, readItem, type InboxItem } from "./inbox-card"
import type { Run } from "./merge"

// What the gate reads beside the diff and the body: the card, the dispatcher's session name (the one sender a card may come from), the repo its PR links name, and whether the visible files read the same at the card's sha and at the head, or why that could not be read.
export type Preview = {
  card: InboxItem | string
  dispatcher: string
  repo: string
  same: boolean | string
}

const DOCS = "web/next/content/docs/"
const VISIBLE = ["css", "ico", "png", "svg", "tsx", "woff2"]

// Pure: the diff's files the owner can see change: one under web/next that draws the page, or a docs page canary does not have; a changed docs page's text is outside it.
export const visibleFiles = ({ added = [], files }: Pick<PrFacts, "added" | "files">): string[] =>
  files.filter(
    (path) =>
      (path.startsWith("web/next/") && VISIBLE.some((end) => path.endsWith(`.${end}`))) ||
      (path.startsWith(DOCS) && path.endsWith(".mdx") && added.includes(path)),
  )

const NO_CHANGE = "no visible change"
export const previewLine = (sha: string, says: string) => `UI preview at ${sha}: ${says}`
const LINE = /^UI preview at ([0-9a-f]{40}): (.+)$/

// Pure: each UI preview line the body holds, on a line of its own: its sha, and the Inbox id it names, null for no visible change; a line in any other words is none.
export const previewLinesOf = (body: string) =>
  body.split(/\r?\n/).flatMap((line): { id: string | null; sha: string }[] => {
    const [, sha = "", says = ""] = LINE.exec(line.trim()) ?? []
    if (says === NO_CHANGE) return [{ id: null, sha }]
    const id = /^Inbox (\S+)$/.exec(says)?.[1] ?? ""
    return INBOX_ID.test(id) ? [{ id, sha }] : []
  })

const CONFIRMED = /^##\s*Tester(?:Bot)?\s*·\s*PASS\s+at\s+[0-9a-f]{7,40}\s*·\s*no visible change$/i

// Pure: the PR numbers a card's row merges, `Merge #<n>, #<n> as shown`; none for any other label.
export const mergedBy = (label: string): number[] => {
  const list = /^Merge (#\d+(?:, #\d+)*) as shown$/.exec(label)?.[1] ?? ""
  return [...list.matchAll(/#(\d+)/g)].map((number) => Number(number[1]))
}

// Pure: whether one line of the card's text names this PR's link and the sha its shots were taken at.
const names = (item: InboxItem, link: string, sha: string): boolean =>
  (item.preview?.text ?? "")
    .split("\n")
    .some(
      (line) =>
        new RegExp(`${link.replaceAll(".", "\\.")}(?!\\d)`, "i").test(line) && line.includes(sha),
    )

// Pure: the preview gate; null for a diff with no visible file, or in a test that hands in no body.
export function previewGate(facts: PrFacts, tester: Verdict | undefined): Gate | null {
  if (facts.body === undefined || visibleFiles(facts).length === 0) return null
  const gate = (detail: string, ok = false): Gate => ({ detail, name: "preview", ok })
  const lines = previewLinesOf(facts.body)
  const [line] = lines
  if (!line)
    return gate(
      `a visible web change waits for the owner's yes: the body holds no "${previewLine(facts.head, "Inbox <id>")}" line, nor "${previewLine(facts.head, NO_CHANGE)}" with a tester's PASS that says the same`,
    )
  if (lines.length > 1)
    return gate(`the body holds ${lines.length} UI preview lines: keep the one for this head`)
  if (line.id === null) {
    if (line.sha !== facts.head)
      return gate(
        `"${NO_CHANGE}" names ${line.sha.slice(0, 7)}, not the head ${facts.head.slice(0, 7)}`,
      )
    return tester?.pass && CONFIRMED.test(tester.text)
      ? gate(tester.text, true)
      : gate(
          `"${NO_CHANGE}" waits for the tester to confirm it: ## TesterBot · PASS at ${facts.head.slice(0, 7)} · ${NO_CHANGE}`,
        )
  }
  if (!facts.preview) return gate(`Inbox ${line.id} was not read`)
  const { card, dispatcher, repo, same } = facts.preview
  const at = `Inbox ${line.id}`
  const link = `https://github.com/${repo}/pull/${facts.n}`
  if (typeof card === "string" && card.includes("no inbox item"))
    return gate(
      `${at} is not in this machine's Inbox: merge from the machine whose Dashboard holds the card, or correct the id in the body (${card})`,
    )
  const refusals = cardRefusals(at, card, {
    dispatcher,
    row: `Merge #${facts.n} as shown`,
    takes: (label) => mergedBy(label).includes(facts.n),
    unnamed: (item) =>
      names(item, link, line.sha)
        ? []
        : [`${at} names no ${link} with ${line.sha} on one line of its text`],
    use: "a preview",
  })
  if (typeof same === "string")
    refusals.push(`the visible files at ${line.sha.slice(0, 7)} could not be read: ${same}`)
  else if (!same)
    refusals.push(
      `the visible files changed since the card's shots at ${line.sha.slice(0, 7)}, or canary changed a line beside them: take new shots and post a new card`,
    )
  return refusals.length > 0
    ? gate(refusals.join("; "))
    : gate(`the owner approved it on ${at}`, true)
}

const TREE = VISIBLE.map((end) => `:(top,glob)web/next/**/*.${end}`)

// The patch id of the visible files' change from canary at a commit: git patch-id --verbatim, which a merge of canary or a moved line leaves alone and an edit of spaces does not; a docs page counts while canary does not have it. --binary and --full-index, so a changed image changes the id too.
async function patchIdAt(git: Run, canary: string, sha: string): Promise<string> {
  const read = async (args: string[]) => {
    const { code, stderr, stdout } = await git(args)
    if (code !== 0) throw new Error(`git ${args[0]} exited ${code}: ${stderr.trim()}`)
    return stdout
  }
  const base = (await read(["merge-base", canary, sha])).trim()
  const diff = (...rest: string[]) =>
    read([
      "diff",
      "--binary",
      "--full-index",
      "--no-color",
      "--no-ext-diff",
      "--no-renames",
      "--no-textconv",
      ...rest,
    ])
  const drawn = await diff(base, sha, "--", ...TREE)
  const pages = await diff("--diff-filter=A", base, sha, "--", `:(top,glob)${DOCS}**/*.mdx`)
  const proc = Bun.spawn(["git", "patch-id", "--verbatim"], {
    stderr: "pipe",
    stdin: new Blob([drawn + pages]),
    stdout: "pipe",
  })
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  const id = out.split(" ")[0] ?? ""
  if (code !== 0 || !id) throw new Error("it holds no visible change to compare")
  return id
}

// Whether the visible files' change reads the same at the card's sha and at the head, so the owner's yes still covers it, or why it could not be read.
export async function sameAt(
  git: Run,
  canary: string,
  sha: string,
  head: string,
): Promise<boolean | string> {
  try {
    if ((await git(["cat-file", "-e", `${sha}^{commit}`])).code !== 0)
      await git(["fetch", "--quiet", "origin", sha])
    return (await patchIdAt(git, canary, sha)) === (await patchIdAt(git, canary, head))
  } catch (error) {
    return (error as Error).message
  }
}

// What the gate reads for a PR whose body names a card and whose diff holds a visible file; undefined for any other, which reads no Inbox.
export async function previewOf(
  facts: Pick<PrFacts, "added" | "body" | "canary" | "files" | "head">,
  { ask, dispatcher, git, repo }: { ask: Run; dispatcher: string; git: Run; repo: string },
): Promise<Preview | undefined> {
  const [line] = previewLinesOf(facts.body ?? "")
  if (!line?.id || visibleFiles(facts).length === 0) return undefined
  const [card, same] = await Promise.all([
    readItem(ask, line.id),
    sameAt(git, facts.canary, line.sha, facts.head),
  ])
  return { card, dispatcher, repo, same }
}
