import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

type Node = {
  attributes?: { name?: string; value?: string | { value: string } | null }[]
  children?: Node[]
  data?: { hProperties?: { id?: string } }
  position?: { start: { line: number } }
  type: string
  url?: string
}

const ROOT = join(import.meta.dir, "../../../../..")
const load = (path: string, from: string) => import(Bun.resolveSync(path, join(ROOT, from)))
// The site's own functions: a page's path from its file, and a heading's anchor from its text.
const { getSlugs } = await load("fumadocs-core/source", "web/next")
const { remarkGfm, remarkHeading } = await load("fumadocs-core/mdx-plugins", "web/next")
const { unified } = await load("unified", "packages/scripts")
const { default: remarkMdx } = await load("remark-mdx", "packages/scripts")
const { default: remarkParse } = await load("remark-parse", "packages/scripts")
const mdx = unified().use(remarkParse).use(remarkMdx).use(remarkGfm).use(remarkHeading)

const CONTENT = "web/next/content"
const walk = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(walk)]

// Each link to a docs page whose page or anchor is not there, as `file:line link`; a relative one resolves as a browser does.
async function broken(root: string) {
  const anchors = new Map<string, Set<string | undefined>>()
  const links: { line: string; to: string; url: URL }[] = []
  for (const file of [...new Bun.Glob(`${CONTENT}/**/docs/**/*.mdx`).scanSync(root)].sort()) {
    const text = await Bun.file(join(root, file)).text()
    // blank, not cut, so each line keeps its number
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, (head) => head.replace(/[^\n]/g, ""))
    const nodes = walk(mdx.runSync(mdx.parse(body)))
    const path = `/${getSlugs(file.slice(CONTENT.length + 1)).join("/")}`
    anchors.set(path, new Set(["", ...nodes.map(({ data }) => data?.hProperties?.id)]))
    for (const { attributes, position, type, url: target } of nodes) {
      const href = attributes?.find(({ name }) => name === "href")?.value
      const literal = typeof href === "object" ? href?.value.replace(/^(["'`])(.*)\1$/, "$2") : href
      const to = type === "image" ? undefined : (target ?? literal)
      const url = new URL(to ?? "", `http://site${path}`)
      if (to) links.push({ line: `${file}:${position?.start.line} ${to}`, to, url })
    }
  }
  expect(links).not.toBeEmpty()
  const bad = links.filter(({ to, url }) => {
    const page = url.pathname.replace(/\/$/, "")
    if (url.host !== "site") return false
    if (to.startsWith("/") && !/^\/(console\/)?docs(\/|$)/.test(page)) return false
    return !anchors.get(page)?.has(decodeURIComponent(url.hash.slice(1)))
  })
  return bad.map(({ line }) => line)
}

test("each link between the docs pages goes to a page and an anchor that are there", async () => {
  expect(await broken(ROOT)).toEqual([])
})

test("a bad link of each shape is named with file, line and link, and one in code is not read", async () => {
  const root = await mkdtemp(join(tmpdir(), "docs-links-"))
  const file = `${CONTENT}/docs/planted.mdx`
  const text = `---
title: "A { alone"
---
## Same
## Same
[a](#same-1) [b](/docs/planted/#same) [c](planted) [d](/dashboard) [e](https://example.com/docs/gone) \`[f](/docs/gone)\` ![g](/docs/gone.png)
\`\`\`md
[h](/docs/gone)
\`\`\`
[i](../gone) [j][ref]

[ref]: /docs/planted#gone
<a href="/docs/gone">k</a> <a href={"#gone"}>l</a>`
  await Bun.write(join(root, file), text)
  const bad = ["10 ../gone", "12 /docs/planted#gone", "13 /docs/gone", "13 #gone"]
  expect(await broken(root)).toEqual(bad.map((link) => `${file}:${link}`))
})
