import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

type Node = { [key: string]: any; children?: Node[] }

const ROOT = join(import.meta.dir, "../../../../..")
const load = (path: string, from: string) => import(Bun.resolveSync(path, join(ROOT, from)))
// The site's own functions: the pages with their paths and relative links, and a heading's anchor from its text.
const { loader } = await load("fumadocs-core/source", "web/next")
const { remarkGfm, remarkHeading } = await load("fumadocs-core/mdx-plugins", "web/next")
const { unified } = await load("unified", "packages/scripts")
const { default: remarkMdx } = await load("remark-mdx", "packages/scripts")
const { default: remarkParse } = await load("remark-parse", "packages/scripts")
const mdx = unified().use(remarkParse).use(remarkMdx).use(remarkGfm).use(remarkHeading)

const CONTENT = "web/next/content"
const walk = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(walk)]

// Each link to a docs page whose page or anchor is not there, as `file:line link`.
async function broken(root: string) {
  const paths = [...new Bun.Glob("**/docs/**/*.mdx").scanSync(join(root, CONTENT))].sort()
  const files = paths.map((path) => ({ data: {}, path, type: "page" }))
  const source = loader({ baseUrl: "/", source: { files } })
  const anchors = new Map<string, Set<string>>()
  const links: { line: string; to: string; url: URL }[] = []
  for (const page of source.getPages()) {
    const file = `${CONTENT}/${page.path}`
    const text = await Bun.file(join(root, file)).text()
    // blank, not cut, so each line keeps its number
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, (head) => head.replace(/[^\n]/g, ""))
    const nodes = walk(mdx.runSync(mdx.parse(body)))
    const parse = (href: string) => URL.parse(href, `http://site${page.url}`)
    const ids = new Set(nodes.map(({ data }) => parse(`#${data?.hProperties?.id ?? ""}`)!.hash))
    anchors.set(page.url, ids)
    for (const { attributes, position, type, url: target } of nodes) {
      const href = attributes?.find(({ name }: Node) => name === "href")?.value
      const literal = typeof href === "object" ? href?.value.replace(/^(["'`])(.*)\1$/, "$2") : href
      const to = type === "image" ? undefined : (target ?? literal)
      const url = parse(target ? source.resolveHref(target, page) : (to ?? ""))
      if (to && url?.host === "site")
        links.push({ line: `${file}:${position?.start.line} ${to}`, to, url })
    }
  }
  expect(links).not.toBeEmpty()
  const bad = links.filter(({ to, url }) => {
    const page = url.pathname.replace(/\/$/, "")
    if (to.startsWith("/") && !/^\/(console\/)?docs(\/|$)/.test(page)) return false
    return !anchors.get(page)?.has(url.hash)
  })
  return bad.map(({ line }) => line)
}

test("each link between the docs pages goes to a page and an anchor that are there", async () => {
  expect(await broken(ROOT)).toEqual([])
})

test("a bad link of each shape is named with file, line and link, and one in code is not read", async () => {
  const root = await mkdtemp(join(tmpdir(), "docs-links-"))
  const file = `${CONTENT}/docs/page.mdx`
  const text = `---
title: "A { alone"
---
## Same
## Same
[a](#same-1) [b](/docs/page/#same) [c](page) [d](./page.mdx#same)
[e](/dashboard) [f](https://example.com/docs/x) http://localhost:PORT/docs
\`[g](/docs/x)\` ![h](/docs/x.png)
\`\`\`md
[i](/docs/x)
\`\`\`
[j](../x) [k](/console/docs/x) [l](#1%) [m][ref]

[ref]: /docs/page#x
<a href="/docs/x">n</a> <a href={"#x"}>o</a>`
  await Bun.write(join(root, file), text)
  const bad = ["12 ../x", "12 /console/docs/x", "12 #1%", "14 /docs/page#x", "15 /docs/x", "15 #x"]
  expect(await broken(root)).toEqual(bad.map((link) => `${file}:${link}`))
})
