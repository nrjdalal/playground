import { describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"

import {
  IMAGE_PREVIEW_EXTENSIONS,
  isPreviewName,
} from "../../../../../api/hono/src/lib/apps/previews"
import { IMAGE_EXTENSIONS } from "../../../../../api/hono/src/lib/dashboard/attachments"
import {
  cardLinks,
  codeLinkParts,
  ownImageSrc,
  refHrefs,
  remarkInboxRefs,
  transcriptLink,
  transcriptUrls,
} from "../../../../../web/next/src/lib/markdown"

const API = "https://api.example.localhost"
const APP = "https://example.localhost"
const ORIGINS = [API, APP]
// A name the dashboard gives an image: a random UUID and an image extension.
const ID = "3ec1fab9-9dd4-4327-8bac-642ce1981bf9.png"

describe("ownImageSrc", () => {
  test("our own attachment loads, on either of our origins or as a path", () => {
    expect(ownImageSrc(`${API}/api/v1/attachments/${ID}`, ORIGINS)).toBe(
      `${API}/api/v1/attachments/${ID}`,
    )
    expect(ownImageSrc(`${APP}/api/v1/attachments/${ID}`, ORIGINS)).toBe(
      `${APP}/api/v1/attachments/${ID}`,
    )
    expect(ownImageSrc(`/api/v1/attachments/${ID}`, ORIGINS)).toBe(
      `${API}/api/v1/attachments/${ID}`,
    )
  })

  test("an image a transcript names by its path from before /api/v1 still loads, as the API still serves it", () => {
    expect(ownImageSrc(`/api/desk/attachments/${ID}`, ORIGINS)).toBe(
      `${API}/api/desk/attachments/${ID}`,
    )
    expect(ownImageSrc("/api/apps/previews/a.png", ORIGINS)).toBe(`${API}/api/apps/previews/a.png`)
  })

  test("any other image does not", () => {
    for (const src of [
      "https://evil.example/x.png",
      `//evil.example/api/v1/attachments/${ID}`,
      `https://evil.example/api/v1/attachments/${ID}`,
      `${API}/api/v1/attachments/${ID}?leak=1`,
      `${API}/api/v1/attachments/${ID}#x`,
      `${API}/api/v1/attachments/../../health`,
      `${API}/api/v1/attachments/a%2F..%2Fb`,
      `${API}/api/v1/attachments/`,
      `${API}/api/v1/attachments/abc`,
      `${API}/api/v1/attachments/3ec1fab9-9dd4-4327-8bac-642ce1981bf9.pdf`,
      `${API}/api/v1/attachments/3ec1fab9-9dd4-4327-8bac-642ce1981bf9.png.svg`,
      `${API}/api/v1/attachments/3EC1FAB9-9DD4-4327-8BAC-642CE1981BF9.png`,
      `${API}/api/asks`,
      `https://user:pw@api.example.localhost/api/v1/attachments/${ID}`,
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      "not a url at all ::",
    ]) {
      expect(ownImageSrc(src, ORIGINS)).toBeNull()
    }
  })

  // The path is a copy of the API's naming, which the web cannot import: an image extension the API adds must load here too.
  test("every image name the API gives loads", () => {
    for (const extension of IMAGE_EXTENSIONS) {
      const src = `${API}/api/v1/attachments/${randomUUID()}.${extension}`
      expect(ownImageSrc(src, ORIGINS)).toBe(src)
    }
  })

  test("a preview image loads, on either of our origins or as a path", () => {
    for (const name of ["spinner-light-1.png", "a.gif", "System_item.2.webp"]) {
      expect(ownImageSrc(`/api/v1/apps/previews/${name}`, ORIGINS)).toBe(
        `${API}/api/v1/apps/previews/${name}`,
      )
      expect(ownImageSrc(`${APP}/api/v1/apps/previews/${name}`, ORIGINS)).toBe(
        `${APP}/api/v1/apps/previews/${name}`,
      )
    }
  })

  test("a preview page, or a name the Previews app would not serve, does not load as an image", () => {
    for (const src of [
      `${API}/api/v1/apps/previews/spinner-preview.html`,
      `${API}/api/v1/apps/previews/a.svg`,
      `${API}/api/v1/apps/previews/a..b.png`,
      `${API}/api/v1/apps/previews/.hidden.png`,
      `${API}/api/v1/apps/previews/a%2F..%2Fb.png`,
      `${API}/api/v1/apps/previews/a.png?x=1`,
      `${API}/api/v1/apps/previews/`,
      `${API}/api/v1/apps/previews`,
      `https://evil.example/api/v1/apps/previews/a.png`,
    ]) {
      expect(ownImageSrc(src, ORIGINS)).toBeNull()
    }
  })

  // The preview path is a copy of the API's name check, which the web cannot import: every image name the API serves loads, and none it refuses does.
  test("a preview image loads exactly when the API would serve its name", () => {
    for (const extension of IMAGE_PREVIEW_EXTENSIONS) {
      for (const name of [
        `a.${extension}`,
        `x-1_2.${extension}`,
        `a..b.${extension}`,
        `-a.${extension}`,
      ]) {
        const loads = ownImageSrc(`${API}/api/v1/apps/previews/${name}`, ORIGINS) !== null
        expect(loads).toBe(isPreviewName(name))
      }
    }
  })

  test("with no origin nothing loads", () => {
    expect(ownImageSrc(`/api/v1/attachments/${ID}`, [])).toBeNull()
  })
})

// The owner trusts these links, so no confirm pop-up: a link opens at once, so its href is the one check left.
describe("transcriptLink", () => {
  test("http and https open, another site's in a new tab", () => {
    expect(transcriptLink("https://github.com/acme/archive/pull/1", APP)).toEqual({
      external: true,
      href: "https://github.com/acme/archive/pull/1",
    })
    expect(transcriptLink("http://example.com/a?b=1#c", APP)).toEqual({
      external: true,
      href: "http://example.com/a?b=1#c",
    })
  })

  test("a path of our own opens on the app's origin, in the same tab", () => {
    expect(transcriptLink("/dashboard?worker=abc", APP)).toEqual({
      external: false,
      href: `${APP}/dashboard?worker=abc`,
    })
    expect(transcriptLink(`${APP}/dashboard/sessions`, APP)?.external).toBe(false)
  })

  // A footnote or a link to a heading stays on the page it is on, rather than resolving to the app's root.
  test("a fragment stays as it is, in this tab", () => {
    expect(transcriptLink("#x", APP)).toEqual({ external: false, href: "#x" })
    expect(transcriptLink("#user-content-fn-1", APP)).toEqual({
      external: false,
      href: "#user-content-fn-1",
    })
  })

  // A browser reads each of these as another host, so none passes as our own path.
  test("a protocol-relative or backslashed path is another site", () => {
    for (const href of [
      "//evil.example/x",
      "/\\evil.example/x",
      "\\\\evil.example/x",
      "/\t/evil.example/x",
    ]) {
      const link = transcriptLink(href, APP)
      expect(link?.external).toBe(true)
      expect(new URL(link!.href).host).toBe("evil.example")
    }
  })

  test("every other scheme, and credentials in the URL, are refused", () => {
    for (const href of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "mailto:someone@example.com",
      "vbscript:msgbox(1)",
      "blob:https://example.com/0f0e",
      "ftp://example.com/x",
      "slack://open",
      "https://user:pw@example.com/",
      "http://[not a url",
    ]) {
      expect(transcriptLink(href, APP)).toBeNull()
    }
  })
})

describe("transcriptUrls", () => {
  const transform = transcriptUrls(ORIGINS, APP)
  const node = (tagName: string) => ({
    children: [],
    properties: {},
    tagName,
    type: "element" as const,
  })

  test("an image or a source keeps only our own attachment", () => {
    expect(transform("https://evil.example/x.png", "src", node("img"))).toBeNull()
    expect(transform("https://evil.example/x.png", "src", node("source"))).toBeNull()
    expect(transform(`${API}/api/v1/attachments/${ID}`, "src", node("img"))).toBe(
      `${API}/api/v1/attachments/${ID}`,
    )
  })

  test("a link keeps an http or https href and drops any other", () => {
    expect(transform("https://example.com/docs", "href", node("a"))).toBe(
      "https://example.com/docs",
    )
    expect(transform("/dashboard", "href", node("a"))).toBe(`${APP}/dashboard`)
    for (const href of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd"]) {
      expect(transform(href, "href", node("a"))).toBeNull()
    }
  })
})

describe("cardLinks", () => {
  test("each one-word label the card links maps to its first href; an image, a label with a space and a code span's ticks do not count", () => {
    const links = cardLinks(
      [
        "```",
        "#1074  done",
        "#10740 open",
        "```",
        "[#1074](https://github.com/acme/app/pull/1074) [#1074](https://example.com/second)",
        "[`ABC-12`](https://linear.app/acme/issue/ABC-12) [two words](https://example.com/two)",
        "![pic](https://example.com/pic.png)",
      ].join("\n"),
    )
    expect([...links]).toEqual([
      ["#1074", "https://github.com/acme/app/pull/1074"],
      ["ABC-12", "https://linear.app/acme/issue/ABC-12"],
    ])
  })
})

describe("codeLinkParts", () => {
  const links = new Map([["#1074", "https://github.com/acme/app/pull/1074"]])

  test("a word the card links becomes a link, and the text around it stays as written", () => {
    expect(codeLinkParts("| #1074 | merged |", links)).toEqual([
      "| ",
      { href: "https://github.com/acme/app/pull/1074", text: "#1074" },
      " | merged |",
    ])
  })

  test("an Inbox ref #iN links to that item", () => {
    expect(codeLinkParts("see #i42.", links)).toEqual(["see ", { ref: 42, text: "#i42" }, "."])
  })

  test("a word the card does not link stays plain", () => {
    expect(codeLinkParts("#1073 open", links)).toEqual(["#1073 open"])
  })

  test("a line holding an anchor word links that anchor's own texts, multi-word and emoji alike, each row to its own page, over a card-wide link", () => {
    const pr = (n: number) => `https://github.com/acme/app/pull/${n}`
    const diffs = (n: number) => `https://diffshub.com/acme/app/pull/${n}`
    const scoped = new Map([
      [
        "#101",
        new Map([
          ["fix the export", pr(101)],
          ["\u{1F7E8}", diffs(101)],
        ]),
      ],
      [
        "#102",
        new Map([
          ["add a flag", pr(102)],
          ["\u{1F7E8}", diffs(102)],
          ["#102", pr(102)],
        ]),
      ],
    ])
    const flat = new Map([["add a flag", "https://example.com/flat"]])
    expect(codeLinkParts("#101  fix the export  \u{1F7E8}  136", flat, scoped)).toEqual([
      "#101  ",
      { href: pr(101), text: "fix the export" },
      "  ",
      { href: diffs(101), text: "\u{1F7E8}" },
      "  136",
    ])
    expect(codeLinkParts("#102  add a flag      \u{1F7E8}  12", flat, scoped)).toEqual([
      { href: pr(102), text: "#102" },
      "  ",
      { href: pr(102), text: "add a flag" },
      "      ",
      { href: diffs(102), text: "\u{1F7E8}" },
      "  12",
    ])
    // a line with no anchor, or one that only starts like an anchor, links none of the anchors' texts
    expect(codeLinkParts("#1010 fix the export \u{1F7E8}", new Map(), scoped)).toEqual([
      "#1010 fix the export \u{1F7E8}",
    ])
  })

  test("two anchors on one line that share a key each keep their own link, from their own place to the next anchor", () => {
    const page = (row: string) => `https://example.com/${row}`
    const own = (row: string) => new Map([["\u{1F7E8}", page(row)]])
    // the map's order is not the line's, so the place on the line decides
    const scoped = new Map([
      ["#102", own("102")],
      ["#101", own("101")],
    ])
    expect(codeLinkParts("\u{1F7E8} #101 \u{1F7E8} | #102 \u{1F7E8}", new Map(), scoped)).toEqual([
      { href: page("101"), text: "\u{1F7E8}" },
      " #101 ",
      { href: page("101"), text: "\u{1F7E8}" },
      " | #102 ",
      { href: page("102"), text: "\u{1F7E8}" },
    ])
  })

  test("an anchor inside a row's own linked title starts no part, so that row's links run on past it", () => {
    const page = (row: string) => `https://example.com/${row}`
    const scoped = new Map([
      ["#101", new Map([["\u{1F7E8}", page("101")]])],
      [
        "#102",
        new Map([
          ["revert #101", page("revert")],
          ["\u{1F7E8}", page("102")],
        ]),
      ],
    ])
    expect(codeLinkParts("#102 revert #101 \u{1F7E8} | #101 \u{1F7E8}", new Map(), scoped)).toEqual(
      [
        "#102 ",
        { href: page("revert"), text: "revert #101" },
        " ",
        { href: page("102"), text: "\u{1F7E8}" },
        " | #101 ",
        { href: page("101"), text: "\u{1F7E8}" },
      ],
    )
  })

  test("a text that belongs to one anchor stays plain in the other's part, a card-wide link and an Inbox ref link in both", () => {
    const scoped = new Map([
      ["#101", new Map([["fix the export", "https://example.com/101"]])],
      ["#102", new Map([["add a flag", "https://example.com/102"]])],
    ])
    const flat = new Map([["docs", "https://example.com/docs"]])
    expect(
      codeLinkParts("#101 add a flag docs #i4 #102 add a flag docs #i4", flat, scoped),
    ).toEqual([
      "#101 add a flag ",
      { href: "https://example.com/docs", text: "docs" },
      " ",
      { ref: 4, text: "#i4" },
      " #102 ",
      { href: "https://example.com/102", text: "add a flag" },
      " ",
      { href: "https://example.com/docs", text: "docs" },
      " ",
      { ref: 4, text: "#i4" },
    ])
  })

  test("a black square is a blank, kept as written, with its emoji presentation mark", () => {
    expect(codeLinkParts("\u2B1B Name  \u2B1B\uFE0F", new Map())).toEqual([
      { blank: "\u2B1B" },
      " Name  ",
      { blank: "\u2B1B\uFE0F" },
    ])
  })

  test("a word that only partly matches stays plain", () => {
    expect(codeLinkParts("#10740 x#1074 #i42a", links)).toEqual(["#10740 x#1074 #i42a"])
  })
})

describe("remarkInboxRefs", () => {
  test("an Inbox ref in a card's text links to its card, while a link's, a code span's, an unknown ref's and a partial match's text stay", () => {
    const tree = {
      children: [
        {
          children: [
            { type: "text", value: "see #i42, #i7 and #i420x." },
            { children: [{ type: "text", value: "#i42" }], type: "link", url: "https://a.test" },
            { type: "inlineCode", value: "#i42" },
          ],
          type: "paragraph",
        },
      ],
      type: "root",
    }
    const hrefs = refHrefs(tree.children[0]?.children[0]?.value ?? "", (ref) =>
      ref === 42 ? "#needs-you-a" : null,
    )
    expect(hrefs).toEqual({ "42": "#needs-you-a" })
    remarkInboxRefs({ hrefs })(tree)
    expect(tree.children[0]?.children).toEqual([
      { type: "text", value: "see " },
      { children: [{ type: "text", value: "#i42" }], type: "link", url: "#needs-you-a" },
      { type: "text", value: ", #i7 and #i420x." },
      { children: [{ type: "text", value: "#i42" }], type: "link", url: "https://a.test" },
      { type: "inlineCode", value: "#i42" },
    ])
  })
})
