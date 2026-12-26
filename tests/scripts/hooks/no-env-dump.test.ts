import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { check } from "../../../scripts/hooks/no-env-dump"

const root = join(import.meta.dir, "..", "..", "..")
const script = join(root, "scripts", "hooks", "no-env-dump.ts")

const input = (command: string, cwd = root) =>
  JSON.stringify({
    cwd,
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: "Bash",
  })
const bash = (command: string, cwd = root) => check(input(command, cwd))
// the shared reader throws past 256 scripts, each eval one more
const UNREAD = `${"eval ".repeat(300)}ls`

describe("a command that prints the environment is refused, with the fix", () => {
  test.each([
    "env",
    "arr=(a $(env) b)",
    "arr=(`env`)",
    "declare -a arr=($(env))",
    "arr+=($(env))",
    "x=( $(env) )",
    "arr=(<(env))",
    "\\env",
    "'env'",
    'e"n"v',
    "env -0",
    "env -i",
    "env FOO=1",
    "env | grep GH_",
    "echo hi && env",
    "(env)",
    "command env",
    "sudo env",
    "bash -c env",
    "sh -c 'printenv'",
    "eval env",
    "printenv",
    "printenv GITHUB_TOKEN",
    "set",
    "set | grep TOKEN",
    "export",
    "export -p",
    "declare -p",
    "declare -x",
    "typeset",
  ])("%s", async (command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-env-dump hook refuses")
    expect(reason).toContain("env VAR=x <command>")
  })
})

describe("a command that runs with the environment, or names it, runs", () => {
  test.each([
    "env VAR=x bun run test",
    "env VAR=x ~/.playground/ops/run-slot.sh me",
    "env VAR=x ~/.playground/ops/run-slot.sh me -- bun run test",
    "env -u FOO node x.js",
    "env PLAYGROUND_ROLE=worker claude -n worker-x",
    "set -e",
    "set -euo pipefail",
    "set -o",
    "export FOO=1",
    "FOO=/usr/bin/env",
    "declare -f",
    "typeset -F",
    'echo "$HOME"',
    "git log --format=env",
    "grep env .env.example",
    "cat .env.example",
    'echo "env"',
    "envsubst < template",
    "bun run --env-file x dev",
    'for s in bash zsh; do env -i PATH=/usr/bin:/bin $s -c "$f"; done',
    'for f in a b; do for s in bash zsh; do env -i PATH=/usr/bin:/bin $s -c "$f"; done; done',
  ])("%s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test("another tool is not read", async () => {
    expect(
      await check(JSON.stringify({ tool_input: { file_path: "env" }, tool_name: "Read" })),
    ).toBeUndefined()
  })

  test("input it cannot read runs", async () => {
    expect(await check("not json")).toBeUndefined()
  })
})

describe("an archive that holds a private path", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-env-dump-"))
  afterAll(() => rmSync(dir, { force: true, recursive: true }))
  const make = (folder: string, names: string[]) => {
    for (const name of names) {
      mkdirSync(dirname(join(dir, folder, name)), { recursive: true })
      writeFileSync(join(dir, folder, name), "x")
    }
    for (const command of [
      ["zip", "-qr", join(dir, `${folder}.zip`), "."],
      ["tar", "-czf", join(dir, `${folder}.tgz`), "."],
    ])
      expect(Bun.spawnSync(command, { cwd: join(dir, folder) }).exitCode).toBe(0)
  }
  make("private", ["doc.txt", "wa-1.json"])
  make("plain", ["doc.txt", "sub/way.json"])
  make("mixed", ["a/.env.local", "a/api-token.json", "a/credentials", "a/doc.txt", "whatsapp/1"])
  make("package", [
    ".env.example",
    "dist/one-time-token/index.d.mts",
    "dist/one-time-token/index.mjs",
    "dist/one-time-token/index.mjs.map",
    "docs/whatsapp/README.md",
    "src/credentials.tsx",
  ])
  writeFileSync(join(dir, "broken.zip"), "x")
  mkdirSync(join(dir, "out"))
  const at = (command: string) => bash(command, dir)

  test.each([
    "unzip private.zip",
    "unzip -qo private.zip -d out",
    "unzip -dlist private.zip",
    "unzip private",
    "unzip private.zip 'wa-*'",
    "/usr/bin/unzip private.zip",
    "F=private.zip; unzip $F",
    `D=${dir}; tar -xzf "$D/private.tgz" -C $D/out`,
    "cd out && unzip ../private.zip",
    `unzip ${dir}/private.zip`,
    "tar xzf private.tgz",
    "tar xfC private.tgz out",
    "tar -xzf private.tgz -C out",
    "tar -xfprivate.tgz",
    "tar --extract --file=private.tgz",
    "tar -x --file private.tgz --exclude='doc*'",
  ])("is refused, with the excludes to add: %s", async (command) => {
    const reason = await at(command)
    expect(reason).toContain("no-env-dump hook refuses")
    expect(reason).toContain(command.includes("tar") ? "--exclude='wa-*'" : "-x 'wa-*' '*/wa-*'")
  })

  test("names the excludes to add to an unzip's own -x, and the call that adds them runs", async () => {
    for (const end of ["", " -d out"]) {
      const reason = await at(`unzip private.zip -x 'doc*'${end}`)
      expect(reason).toContain("or add 'wa-*' '*/wa-*' to its -x.")
      expect(await at(`unzip private.zip -x 'doc*' 'wa-*' '*/wa-*'${end}`)).toBeUndefined()
    }
  })

  // refused by its listing where bsdtar is installed, and as one the hook cannot list where it is not
  test("is refused for bsdtar too", async () => {
    expect(await at("bsdtar -xzf private.tgz")).toContain("no-env-dump hook refuses")
    expect(await at("bsdtar -tzf private.tgz")).toBeUndefined()
  })

  test("names an exclude for each kind it holds, and they pass", async () => {
    const zip = "-x '*credential*' '.env*' '*/.env*' '*token*' 'whatsapp/*' '*/whatsapp/*'"
    const tar =
      "--exclude='*credential*' --exclude='.env*' --exclude='*token*' --exclude='whatsapp'"
    expect(await at("unzip mixed.zip")).toContain(zip)
    expect(await at("tar xf mixed.tgz")).toContain(tar)
    expect(await at(`unzip mixed.zip ${zip} -d out`)).toBeUndefined()
    expect(await at(`tar xf mixed.tgz ${tar} -C out`)).toBeUndefined()
  })

  test.each([
    "unzip private.zip -x 'wa-*'",
    "unzip private.zip 'doc*' -d out",
    "unzip -l private.zip",
    "unzip -t private.zip",
    "unzip -p private.zip doc.txt",
    "unzip -Z1 private.zip",
    "unzip -v private.zip",
    "unzip private.zip -l",
    "unzip",
    "tar xzf private.tgz --exclude='wa-*'",
    "tar -xzf private.tgz ./doc.txt",
    "tar -tzf private.tgz",
    "tar czf new.tgz private",
    "unzip plain.zip",
    "F=plain; mkdir -p out/$F && unzip $F.zip -d out/$F",
    "unzip -qo plain.zip -d out",
    "tar xzf plain.tgz",
    "unzip package.zip",
    "tar xzf package.tgz",
    "echo unzip private.zip",
  ])(
    "runs when the call leaves it out, only lists, or takes a plain archive: %s",
    async (command) => {
      expect(await at(command)).toBeUndefined()
    },
  )

  test("this repo's own archive runs whole", async () => {
    const archive = Bun.spawnSync([
      "git",
      "-C",
      root,
      "archive",
      `--output=${dir}/repo.tar`,
      "HEAD",
    ])
    expect(archive.exitCode).toBe(0)
    expect(await at("tar xf repo.tar -C out")).toBeUndefined()
  })

  test.each([
    ".env.local",
    "credentials",
    "credentials.sql",
    "token.json",
    "wa-1.ts",
    "whatsapp/1",
  ])("a name that is no source file, or any wa- name, stays refused: %s", async (name) => {
    const folder = `one-${name.replace(/\W/g, "-")}`
    make(folder, [name])
    expect(await at(`unzip ${folder}.zip`)).toContain("no-env-dump hook refuses")
    expect(await at(`tar xf ${folder}.tgz`)).toContain("no-env-dump hook refuses")
  })

  test.each([
    "unzip broken.zip",
    "unzip missing.zip",
    'unzip "$NOT_SET"',
    "for f in private; do unzip $f.zip; done",
    "unzip *.zip",
    "ls *.zip | xargs -n1 unzip",
    "cat private.tgz | tar xz",
    "tar xzf -",
    "ls *.zip | xargs -n1 unzip -qo",
    "ls *.zip | xargs -n1 unzip -d out",
    "ls *.zip | xargs -n1 unzip -o -d out",
    "find . -name '*.zip' -exec unzip -qo {} -d out \;",
    "find . -name '*.tgz' -exec tar -xzf {} \;",
    "find . -name 'private.zip' -execdir unzip {} +",
    "find sub -name plain.zip -execdir unzip plain.zip \;",
    "cp private.zip plain.zip && unzip -qo plain.zip",
    "cat private.zip > plain.zip && unzip plain.zip",
    "curl -s https://example.com/a -o plain.zip && unzip -qo plain.zip",
    "curl -s https://example.com/a --output=plain.zip && unzip -qo plain.zip",
    'cd "$NOWHERE" && unzip plain.zip',
  ])("is refused when it cannot be listed: %s", async (command) => {
    expect(await at(command)).toContain("cannot list")
  })

  test("a saved archive's member or option it cannot list by has its way out in the reason", async () => {
    for (const [command, instead] of [
      ["tar -xzf plain.tgz missing.txt", "tar -xzf plain.tgz"],
      ["tar -xzf plain.tgz --owner me", "tar -xzf plain.tgz --owner=me"],
    ]) {
      expect(await at(command)).toContain("naming only members it holds")
      expect(await at(instead)).toBeUndefined()
    }
  })

  // each call beside the one its reason asks for, which runs
  test.each([
    ["unzip -W plain.zip", "unzip plain.zip"],
    ["unzip plain.zip -x 'doc*' -x 'wa-*'", "unzip plain.zip -x 'doc*' 'wa-*'"],
    ["unzip private.zip -x 'doc*' -d out -x 'wa-*'", "unzip private.zip -x 'doc*' 'wa-*' -d out"],
    [
      "unzip -W private.zip -x '*token*' '*credential*' '*.env*' 'wa-*' 'whatsapp*'",
      "unzip private.zip -x '*token*' '*credential*' '*.env*' 'wa-*' 'whatsapp*'",
    ],
  ])("is refused for -W or a second -x, with its own way out: %s", async (command, instead) => {
    expect(await at(command)).toContain("Drop -W, and put every exclude after one -x.")
    expect(await at(instead)).toBeUndefined()
  })

  test.each([
    "~/.playground/ops/run-slot.sh me -- unzip -qo private.zip",
    "~/.playground/ops/run-slot.sh me -- tar -xzf private.tgz",
    "F=private.zip; ~/.playground/ops/run-slot.sh me -- unzip -qo $F",
    "unzip private.zip -x 'doc*' -d out 'wa-*'",
  ])("is refused through run-slot, and for a member after -d: %s", async (command) => {
    expect(await at(command)).toContain("the archive holds a private path")
  })

  test.each([
    "~/.playground/ops/run-slot.sh me -- unzip -qo plain.zip",
    "ls *.zip | xargs -n1 unzip -l",
    "find . -name '*.zip' -exec unzip -l {} \;",
    `cd "$NOWHERE" && unzip ${dir}/plain.zip`,
    "ls -l plain.zip && unzip plain.zip",
    "cp doc.txt out && unzip plain.zip",
    "shasum -a 256 plain.zip && unzip plain.zip",
    "[[ -f plain.zip ]] && unzip plain.zip",
    "F=plain.zip; ~/.playground/ops/run-slot.sh me -- unzip -qo $F",
  ])("runs when it only lists, or the archive reads: %s", async (command) => {
    expect(await at(command)).toBeUndefined()
  })

  test("is refused when the reader throws on a call that reads as an extraction", async () => {
    for (const command of [
      "tar -xzf private.tgz",
      "tar -C out -xzf private.tgz",
      "tar xzf private.tgz",
      "tar --get -f private.tgz",
      "unzip private.zip",
    ])
      expect(await at(`${UNREAD}; ${command}`)).toContain("could not read this call (RangeError")
    for (const command of ["ls", "tar -tzf private.tgz", "tar czf new.tgz private"])
      expect(await at(`${UNREAD}; ${command}`)).toBeUndefined()
  })

  test("in capitals or a mixed case is refused, its excludes spelled as the archive spells it", async () => {
    make("upper", ["TOKEN.json", "WA-1.json", "WHATSAPP/1", "doc.txt"])
    make("cased", [".Env.local", "My-Credentials.json", "Src/Token.TS", "doc.txt"])
    const upper = await at("unzip upper.zip")
    expect(upper).toContain("-x '*TOKEN*' 'WA-*' '*/WA-*' 'WHATSAPP/*' '*/WHATSAPP/*'")
    expect(await at("tar xf upper.tgz")).toContain(
      "--exclude='*TOKEN*' --exclude='WA-*' --exclude='WHATSAPP'",
    )
    expect(await at("unzip cased.zip")).toContain("-x '*Credential*' '.Env*' '*/.Env*'.")
    const excludes = "--exclude='*Credential*' --exclude='.Env*'"
    expect(await at("tar xf cased.tgz")).toContain(`${excludes}.`)
    expect(await at(`tar xf cased.tgz ${excludes} -C out`)).toBeUndefined()
  })

  test("that takes too long to list is refused with a way that lists fast", async () => {
    // a tar that ends by the signal the hook's own time limit sends
    const bin = join(dir, "bin")
    mkdirSync(bin)
    writeFileSync(join(bin, "tar"), "#!/bin/sh\nkill $$\n")
    chmodSync(join(bin, "tar"), 0o755)
    const { PATH } = process.env
    process.env.PATH = `${bin}:${PATH}`
    try {
      expect(await at("tar xzf plain.tgz")).toContain("Decompress it with a call of its own")
    } finally {
      process.env.PATH = PATH
    }
  })
})

test("the script exits 2 with the reason on stderr", async () => {
  const proc = Bun.spawn(["bun", "--no-env-file", script], {
    env: { ...process.env, PLAYGROUND_ROLE: "worker" },
    stderr: "pipe",
    stdin: new Blob([input("env")]),
  })
  expect(await proc.exited).toBe(2)
  expect(await new Response(proc.stderr).text()).toContain("no-env-dump hook refuses env")
})
