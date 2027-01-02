import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  bothWays,
  lex,
  lexText,
  MAX_STEPS,
  type Reading,
  run as walk,
  withReading,
} from "../../../scripts/hooks/shell"
import { machineTest, zshMissing } from "../../machine"
import { overLength, stepsOf } from "./pace"

const SHELLS = [
  [Bun.which("bash"), "-c"],
  [Bun.which("zsh"), "-fc"],
] as const
const cwd = mkdtempSync(join(tmpdir(), "shell-parity-"))
afterAll(() => rmSync(cwd, { force: true, recursive: true }))

const WORD = /^w\d+$/
// The words the shell's echoes print, with no program but its builtins to run
async function printed([shell, flag]: (typeof SHELLS)[number], line: string): Promise<string[]> {
  const run = Bun.spawn([shell!, flag, line], {
    cwd,
    env: { LC_ALL: "C", PATH: cwd },
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  })
  const text = await new Response(run.stderr).text()
  await run.exited
  return [...new Set(text.split("\n").filter((word) => WORD.test(word)))].sort()
}
// The words the reader's echo commands hold, or undefined for a line it does not read
function read(line: string): string[] | undefined {
  const reading: Reading = {}
  try {
    const { commands } = withReading(reading, () => lex(line))
    if (reading.unread) return
    const words = commands.flatMap((c) =>
      c.words.flatMap((w, i) => (w.value === "echo" ? (c.words[i + 1]?.value ?? []) : [])),
    )
    return [...new Set(words.filter((word) => WORD.test(word)))].sort()
  } catch {
    return
  }
}

// Each `echo` prints to stderr, so a substitution's shows too.
const say = (n: number) => `echo w${n} >&2`

const VALUES: Record<string, string> = {
  "a backquoted command in quotes": `x="\`${say(1)}\`"; ${say(2)}`,
  "a brace group": `{ ${say(1)}; ${say(2)}; }`,
  "a case in a substitution": `x=$(case a in a) ${say(1)};; esac); ${say(2)}`,
  "a case with quoted patterns": `case ")" in ")") ${say(1)};; esac; ${say(2)}`,
  "a default in a parameter": `x=\${y:-one two}; ${say(1)}`,
  "a default with a command": `x=\${y:-$(${say(1)})}; ${say(2)}`,
  "a default with a quoted brace": `x=\${y:-"}"}; ${say(1)}`,
  "a for loop": `for x in a "b c" 'd'; do ${say(1)}; done; ${say(2)}`,
  "a function": `f() { ${say(1)}; }; f; ${say(2)}`,
  "a list": `x=(a b c); ${say(1)}`,
  "a list on its own lines": `x=(\n  a\n  "b c"\n  'd'\n)\n${say(1)}`,
  "a list with a command": `x=(a $(${say(1)}) b); ${say(2)}`,
  "a list with an escaped space": `x=(a\\ b c); ${say(1)}`,
  "a list with an index": `x=([1]=a [2]="b"); ${say(1)}`,
  "a list with notes beside a text of numbers": `x=(a # it's\nb); : "of 69" "on 69" | ${say(1)}; ${say(2)}`,
  "a list with notes": `x=(\n  a # it's the first\n  b # "the second\n  # (the rest\n  c\n)\n${say(1)}`,
  "a list with parens in quotes": `x=("(" ')' "a)b"); ${say(1)}`,
  "a longer list": `x=(a b); x+=(c "d"); ${say(1)}`,
  "a longer list before a command": `x+=(c "d") ${say(1)}; ${say(2)}`,
  "a note after a command": `${say(1)} # it's done\n${say(2)}`,
  "a note in a substitution": `x=$(\n  # it's (one\n  ${say(1)}\n)\n${say(2)}`,
  "a parameter with apostrophes": `: "\${y:-'one'}" "\${y:-'two'}"\n: "don't"; ${say(1)}`,
  "a parameter with a pattern": `y=a.b; x=\${y%.*}; x=\${y#*.}; ${say(1)}`,
  "a quoted assignment before a list": `y="a b" x=(c # it's\nd); ${say(1)}`,
  "a quoted parameter": `x="\${y:-one two}"; ${say(1)}`,
  "a subshell": `(${say(1)}; (${say(2)})); ${say(3)}`,
  "a substitution in quotes": `x="a $(${say(1)}) b"; ${say(2)}`,
  "a substitution with quotes": `x="$(: "a)" 'b)'; ${say(1)})"; ${say(2)}`,
  "a test of a pattern": `[[ ab =~ ^(a|b)+$ ]] && ${say(1)}; ${say(2)}`,
  "ansi quotes": `x=$'it\\'s'; ${say(1)}`,
  arithmetic: `x=$((1 + (2 * 3))); ${say(1)}`,
  "an index with a sign": `x[16#2]=a; ${say(1)}`,
  "arithmetic as a command": `((1 + (2 * 3))); ${say(1)}`,
  "arithmetic with a base": `x=$((16#ff)); ${say(1)}`,
  "arithmetic in brackets": `x=$[1 + 2]; ${say(1)}`,
  "arithmetic with a shift": `x=$((1 << 2)); ${say(1)}`,
  "nested quotes": `x="$(: "$(${say(1)})")"; ${say(2)}`,
  "nested subshells in a substitution": `x=$( (${say(1)}); (${say(2)})); ${say(3)}`,
  "timed arithmetic in a group": `if :; then time { ((1 << 2))\n${say(1)}; }; fi; ${say(2)}`,
}

const HEREDOCS: Record<string, string> = {
  "a body with a command": `: <<END\n$(${say(1)})\nEND\n${say(2)}`,
  "a body with quotes": `: <<END\nit's "one (\nEND\n${say(1)}`,
  "a body with tabs": `: <<-END\n\tone\n\tEND\n${say(1)}`,
  "a quoted end word": `: <<'END'\n$(not run) \`nor this\nEND\n${say(1)}`,
  "a quoted end word with a sign": `: <<'$END'\none\n$END\n${say(1)}`,
  "in a brace group": `{ : <<END; }\none (\nEND\n${say(1)}`,
  "in a function": `f() { : <<END; ${say(1)}; }\none (\nEND\nf; ${say(2)}`,
  "in a loop": `for x in a; do : <<END; done\none (\nEND\n${say(1)}`,
  "in a subshell": `(: <<END)\nit's one\nEND\n${say(1)}`,
  "in a substitution": `x=$(: <<END\nit's one\nEND\n)\n${say(1)}`,
  "two on a line": `: <<ONE <<TWO\nit's\nONE\n"two\nTWO\n${say(1)}`,
  "with a command after it": `: <<END && ${say(1)}\none\nEND\n${say(2)}`,
}

describe("the reader gives the same commands as the shell", () => {
  for (const [name, line] of Object.entries({ ...VALUES, ...HEREDOCS }))
    machineTest(zshMissing(), name, async () => {
      const [bash, zsh] = await Promise.all(SHELLS.map((shell) => printed(shell, line)))
      expect(bash).toEqual(zsh!)
      expect(bash!.length).toBeGreaterThan(0)
      expect(read(line)).toEqual(bash)
    })

  machineTest(zshMissing(), "in lines put together from fixed seeds", async () => {
    const lines = Array.from({ length: 240 }, (_, seed) => made(seed + 1))
    const outs = await Promise.all(
      SHELLS.map(async (shell) => {
        const out: string[][] = []
        for (let at = 0; at < lines.length; at += 8)
          out.push(...(await Promise.all(lines.slice(at, at + 8).map((l) => printed(shell, l)))))
        return out
      }),
    )
    const missed: string[] = []
    let same = 0
    for (const [k, line] of lines.entries()) {
      const words = read(line)
      if (!words) continue
      const wanted = new Set([...outs[0]![k]!, ...outs[1]![k]!])
      if ([...wanted].every((word) => words.includes(word))) same++
      else missed.push(line)
    }
    expect(missed).toEqual([])
    expect(same).toBeGreaterThan(180)
  })
})

describe("a line the shells end apart is unread", () => {
  test.each([
    ["an apostrophe with no pair in a parameter", `: "\${y:-it's}"; : "it's"`],
    ["a quote as a pattern", `: "\${y%'"'}"`],
    ["a heredoc left open in a glob group", ": a (: <<END\none\n)\nEND"],
  ])("%s", (_, line) => {
    const reading: Reading = {}
    expect(() => withReading(reading, () => lex(line))).toThrow(RangeError)
    expect(reading.unread).toBeDefined()
  })
  test("a value with no end", () => {
    const reading: Reading = {}
    withReading(reading, () => lex(': "one'))
    expect(reading.unread).toBeDefined()
  })
})

describe("an assignment before a command changes nothing else about it", () => {
  const flags = (line: string) => {
    const { chained, orRun, unsure, words } = lex(line).commands.at(-1)!
    return { chained, orRun, unsure, words: words.slice(-2).map((w) => w.value) }
  }
  test.each([["x=(1)"], ["x+=(1)"]])("%s", (lead) => {
    for (const by of ["||", "&&", "|", ";"])
      expect(flags(`: ${by} ${lead} cd a`)).toEqual(flags(`: ${by} cd a`))
    expect(lex(`y=b ${lead} cd a`).commands[0]!.words[0]!.value).toBe("y=b")
  })
})

describe("a refusal by either reading of a call stands", () => {
  // the words the call's text holds, as a judge that refuses `word` sees them
  const judge = (line: string, word: string) => async () => {
    const all = lex(line).commands.map((c) => c.words[0]?.value)
    return all.includes(word) ? "refused" : undefined
  }
  const line = "x=(a # b)\none\n)\ntwo"
  test.each([["one"], ["two"]])("%s", async (word) => {
    expect(await bothWays({}, judge(line, word))).toBe("refused")
  })
  test("a call that reads alike both ways is judged once", async () => {
    let times = 0
    const once = async () => void (lex("x=(a b); one"), times++)
    expect(await bothWays({}, once)).toBeUndefined()
    expect(times).toBe(1)
  })
})

describe("a text that may be no shell is read by the flat rules", () => {
  test.each([
    ["an awk program", `/"/ { print $1 "(" }`],
    ["a jq filter", `.[] | select(.name | test("a\\("))`],
    ["a perl expression", `s/it's (/x/`],
    ["a sed script", `s/a(/b/g`],
  ])("%s", (_, text) => {
    const reading: Reading = {}
    expect(withReading(reading, () => lexText(text)).commands.length).toBeGreaterThan(0)
    expect(reading).toEqual({})
  })

  test.each([
    ["a group", "(: a; : b"],
    ["a heredoc in a group", "(: <<END\none\nEND\n: a\n: b"],
    ["a substitution", "$(: a; : b"],
  ])("the commands in %s are given", (_, text) => {
    const words = lexText(text).commands.map((c) => c.words.map((w) => w.value).join(" "))
    expect(words).toEqual(expect.arrayContaining([": a", ": b"]))
  })

  test("a script it holds is read so too", async () => {
    const env = { cwd: "/", files: new Map(), known: {}, process: {}, vars: new Map() }
    const reading: Reading = {}
    await withReading(reading, () => walk(lexText("sh -c 'x=(a; f('"), env, async () => undefined))
    expect(reading.unread).toBeUndefined()
  })
})

describe("a long or deep value is read in steps that grow with its length", () => {
  const long = Array.from({ length: 4000 }, (_, i) => `item${i}`).join(" ")
  const DEEP = 60
  // a line of its length takes one to three steps a character, and a value read once on trial and once more at each depth stays under 200
  test.each([
    ["a deep parameter", `x=${"${y:-".repeat(DEEP)}a${"}".repeat(DEEP)}; ${say(1)}`],
    ["a deep substitution", `x=${"$(: ".repeat(DEEP)}a${")".repeat(DEEP)}; ${say(1)}`],
    ["deep arithmetic", `x=${"$((1 + ".repeat(DEEP)}1${"))".repeat(DEEP)}; ${say(1)}`],
    ["deep subshells", `x=${"$((: ".repeat(DEEP)}a${") )".repeat(DEEP)}; ${say(1)}`],
    ["a long list", `x=(${long}); ${say(1)}`],
    ["a long quoted text", `x="${long}"; ${say(1)}`],
    ["a long command", `: ${long}; ${say(1)}`],
  ])("%s", async (_, line) => {
    const [words, steps] = await stepsOf(async () => read(line))
    expect(words).toEqual(["w1"])
    expect(steps).toBeLessThan(200 * line.length)
  })

  // 64 KB over 8 KB is 8 times the work where the reader takes each character once, and 64 times where it starts again at each
  const CHARS = 8192
  test.each([
    ["a list with a group on each line", "a=(x(N))\n", ""],
    ["a long command", "a ", ": "],
    ["a note of many signs", "# ", "(: a) "],
    ["many heredocs in substitutions", "x=$(cat <<E\ny\nE\n)\n", ""],
    ["many heredocs that end at a paren", "x=$(cat <<E\ny\nE)\n", ""],
    ["many braces", "{ ", ""],
    ["many groups", "(: a); ", ""],
  ])(
    "%s",
    async (_, piece, lead) => {
      const line = (chars: number) => lead + piece.repeat(chars / piece.length)
      expect(read(line(8 * CHARS))).toBeDefined()
      const ratio = await overLength(async (each) => read(each), line(CHARS), line(8 * CHARS))
      expect(ratio).toBeLessThan(32)
    },
    0,
  )

  const OPENERS = [
    "$((: ",
    "$(: ",
    "${y:-",
    '"${y:-',
    "x=(a ",
    "(: ",
    "{ : ;",
    "[[ ( a == ",
    "a[",
    "f (a|",
    "((",
    "{a ",
  ]
  test("any two openers put in one another stay under the limit of a call", async () => {
    for (const one of OPENERS)
      for (const two of OPENERS) {
        const [, steps] = await stepsOf(async () => read((one + two).repeat(40)))
        expect([one + two, steps < MAX_STEPS / 4]).toEqual([one + two, true])
      }
  })

  test.each([["(("], ["a[\n"]])("past the limit a call is unread: %j", (piece) => {
    const reading: Reading = {}
    expect(() => withReading(reading, () => lex(piece.repeat(20_000)))).toThrow(RangeError)
    expect(reading.unread).toBeDefined()
  })
})

// A line of ordinary pieces, the same for the same seed on every machine
function made(seed: number): string {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!
  const many = (n: number, piece: () => string, by: string) =>
    Array.from({ length: 1 + Math.floor(next() * n) }, piece).join(by)
  let words = 0
  const command = (depth: number): string => {
    if (depth === 0) return say(++words)
    return pick([
      () => say(++words),
      () => `: ${many(3, () => word(depth - 1), " ")}`,
      () => `x=${word(depth - 1)}`,
      () => `x=(${many(3, () => word(depth - 1), " ")})`,
      () =>
        `x=(\n${many(3, () => `  ${word(0)}${pick(["", " # it's one", ' # "two', " # (three"])}\n`, "")})`,
      () => `x+=(${word(depth - 1)}) ${say(++words)}`,
      () => `y=${word(0)} x=(${word(depth - 1)} # it's one\n)`,
      () => `: "\${y:-'one'}" ${word(depth - 1)} "\${y:-'two'}"`,
      () => `(${list(depth - 1)})`,
      () => `time (${list(depth - 1)}\n)`,
      () => `{ ${list(depth - 1)}; }`,
      () => `if :; then ${list(depth - 1)}; fi`,
      () => `for z in a b; do ${list(depth - 1)}; done`,
      () => `case a in ${pick(["a", "(a", "a|b", '"a"'])}) ${list(depth - 1)};; esac`,
      () => `: <<${pick(["END", "'END'"])}\n${pick(["it's one", '"two', "(three", "four"])}\nEND`,
    ])()
  }
  const list = (depth: number) => many(3, () => command(depth), "\n")
  const word = (depth: number): string =>
    pick([
      () => "one",
      () => "'two (2'",
      () => '"three )"',
      () => "four\\ 4",
      () => "$'it\\'s'",
      ...(depth === 0
        ? []
        : [
            () => `$(${list(depth - 1)}\n)`,
            () => `"$(${list(depth - 1)}\n)"`,
            () => `\${y:-${word(depth - 1)}}`,
            () => `$((1 + ${pick(["2", "(3)", "16#ff"])}))`,
          ]),
    ])()
  return `${list(3)}\n${say(++words)}`
}
