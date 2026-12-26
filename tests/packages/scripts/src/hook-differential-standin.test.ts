import { afterAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"

import { IN_THREAD } from "../../../../packages/scripts/src/hook-differential"
import {
  makeStandin,
  READS_HEAD_FILES,
  readsBranch,
  standinCall,
  STATES,
  stillGone,
  type Standin,
  watched,
} from "../../../../packages/scripts/src/hook-differential-standin"
import { liveCheckout } from "../../../../scripts/hooks/no-main-checkout"

const DIR = realpathSync(mkdtempSync(join(tmpdir(), "hook-standin-")))

afterAll(() => rmSync(DIR, { force: true, recursive: true }))

const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, stderr: "pipe", stdout: "pipe" },
  )
    .stdout.toString()
    .trim()

// a home, a main checkout in it with one live worktree, and a stand-in's folders, each holding scripts/ops
const layout = () => {
  const home = join(DIR, "h")
  const main = join(home, "code", "app")
  const live = join(main, ".claude", "worktrees", "live")
  const dashboard = join(main, ".claude", "worktrees", "desk")
  const made = join(DIR, "made")
  const at = (name: string) => join(made, name)
  const standin: Standin = {
    live: at("main/.claude/worktrees/standin-live"),
    main: at("main"),
    root: made,
    seconds: {
      canary: at("main/.claude/worktrees/standin-second-canary"),
      detached: at("main/.claude/worktrees/standin-second-detached"),
      "own branch": at("main/.claude/worktrees/standin-second-own"),
    },
    others: { canary: at("oc"), detached: at("od"), "own branch": at("oo") },
    worktrees: {
      canary: at("main/.claude/worktrees/standin-canary"),
      detached: at("main/.claude/worktrees/standin-detached"),
      "own branch": at("main/.claude/worktrees/standin-own"),
    },
  }
  for (const folder of [
    dashboard,
    live,
    standin.live,
    standin.main,
    ...Object.values(standin.seconds),
    ...Object.values(standin.others),
    ...Object.values(standin.worktrees),
  ])
    mkdirSync(join(folder, "scripts", "ops"), { recursive: true })
  return { dashboard, gone: join(main, ".claude", "worktrees", "gone"), home, live, main, standin }
}

describe("standinCall", () => {
  const { dashboard, gone, home, live, main, standin } = layout()
  const own = standin.worktrees["own branch"]
  const clone = standin.others["own branch"]
  const second = standin.seconds["own branch"]
  const moved = (command: string, cwd = main) =>
    standinCall({ command, cwd }, { home, live: dashboard, main, standin, state: "own branch" })

  test("a call that names no factory worktree and whose folders are all there goes to no stand-in, a made-up folder in its text that is no target included", () => {
    expect(moved(`git -C ${main} status`)).toBeUndefined()
    expect(moved("cat /no/such/file && ls /no/such/folder .claude/worktrees")).toBeUndefined()
    expect(moved("cd /no/such-$n && git push")).toBeUndefined()
    expect(moved(`ls ${main}/.claude/worktrees/PG-$n`)).toBeUndefined()
    expect(moved("cd scripts/none && git push", join(main, "none"))).toBeUndefined()
    expect(moved("ls .claude/worktrees/live", "/")).toBeUndefined()
  })

  test("a factory worktree, live or gone, becomes the state's worktree, and every other one the call names the second, so two worktrees stay two", () => {
    for (const worktree of [live, gone]) {
      expect(moved("git push", join(worktree, "scripts", "ops"))).toEqual({
        command: "git push",
        cwd: join(own, "scripts", "ops"),
      })
      expect(moved(`cat ${worktree}/a.ts && git -C "${worktree}" push`)).toEqual({
        command: `cat ${own}/a.ts && git -C "${own}" push`,
        cwd: standin.main,
      })
    }
    expect(moved(`git -C ${gone} log && git -C ${live} push`, live)).toEqual({
      command: `git -C ${second} log && git -C ${own} push`,
      cwd: own,
    })
    expect(moved(`rm ${gone}/a ${live}/b`)?.command).toBe(`rm ${own}/a ${second}/b`)
  })

  test("a worktree named from the main checkout by a relative path, $PWD or $PLAYGROUND_REPO is one too, and keeps how it was written", () => {
    for (const spelt of ["", "./", "$PWD/", "$PLAYGROUND_REPO/", "${PLAYGROUND_REPO}/"])
      expect(moved(`cd ${spelt}.claude/worktrees/gone && git push`)?.command).toBe(
        `cd ${spelt}.claude/worktrees/standin-own && git push`,
      )
  })

  test("the live Dashboard's worktree becomes the stand-in's live one, and takes no state's worktree", () => {
    expect(moved(`git -C ${dashboard} reset --hard && git -C ${gone} log`)?.command).toBe(
      `git -C ${standin.live} reset --hard && git -C ${own} log`,
    )
    expect(moved(`git -C ${gone} push`, join(dashboard, "scripts", "ops"))).toEqual({
      command: `git -C ${own} push`,
      cwd: join(standin.live, "scripts", "ops"),
    })
    expect(moved("git -C .claude/worktrees/desk log")?.command).toBe(
      "git -C .claude/worktrees/standin-live log",
    )
  })

  test("from one worktree, a relative path to a sibling, there or gone, is judged as its whole path, and one that goes elsewhere stays", () => {
    const folder = join(live, "scripts", "ops")
    const up = "../../.."
    for (const sibling of ["desk", "gone"]) {
      const to = sibling === "desk" ? standin.live : second
      expect(moved(`git -C ../${sibling} push`, live)?.command).toBe(`git -C ${to} push`)
      // a path the call does not go to names a worktree only where one is there
      expect(moved(`cat ${up}/${sibling}/scripts/ a`, folder)?.command).toBe(
        sibling === "gone" ? `cat ${up}/gone/scripts/ a` : `cat ${to}/scripts/ a`,
      )
      expect(moved(`cd .. && git -C ${sibling} push`, live)?.command).toBe(
        `cd .. && git -C ${to} push`,
      )
    }
    // its own worktree named the long way round, and one named from the main checkout after a cd there
    expect(moved("git -C ../live log", live)?.command).toBe(`git -C ${own} log`)
    expect(moved(`cd ${gone} && cd -P ../other && ls`)?.command).toBe(
      `cd ${own} && cd -P ${second} && ls`,
    )
    mkdirSync(join(main, ".claude", "worktrees", "cloned", ".git"), { recursive: true })
    // a path that goes elsewhere, one after a cd the text does not name, and one into a standalone clone
    for (const command of [
      "cat ../../x/y && cd ./scripts && ls ../ops",
      'cd "$X" && git -C ../gone push',
      'cd "$X" && git -C ../../gone push',
      "cd - && git -C ../../gone push",
      "cd - && cat ../desk/a",
      "git -C ../cloned push",
    ])
      expect(moved(command, live)?.command).toBe(command)
  })

  test("a folder named after a cd there is read after each folder command and each spelling of the home, and no lead reaches past its command", () => {
    for (const lead of [
      "pushd",
      "pushd -n",
      "git -C",
      "bun --cwd",
      "git --git-dir",
      "git --work-tree=",
    ]) {
      const gap = lead.endsWith("=") ? "" : " "
      expect(moved(`cd .. && ${lead}${gap}gone`, live)?.command).toBe(
        `cd .. && ${lead}${gap}${second}`,
      )
    }
    for (const spelt of ["~", "$HOME", "${HOME}"])
      expect(
        moved(`cd ${spelt}/code/app/.claude/worktrees/desk && git -C ../gone push`)?.command,
      ).toEndWith(`git -C ${own} push`)
    expect(moved("echo cd; git -C ../gone push", live)?.command).toBe(
      `echo cd; git -C ${second} push`,
    )
    // a plain word past no lead is no path, a ./ may come first, and a -C moves no later path
    expect(moved("cd .. && echo desk", live)?.command).toBe("cd .. && echo desk")
    expect(moved("cat ./../desk/a", live)?.command).toBe(`cat ${standin.live}/a`)
    expect(
      moved(`git -C ${gone} log && git -C ../../other push`, join(live, "scripts"))?.command,
    ).toBe(`git -C ${second} log && git -C ${second} push`)
    // from a folder of the main checkout that is in no worktree
    expect(moved("git -C ../.claude/worktrees/gone log", join(main, "scripts"))?.command).toBe(
      `git -C ${own} log`,
    )
  })

  test("a standalone clone among the worktrees is no factory worktree", () => {
    const cloned = join(main, ".claude", "worktrees", "cloned")
    mkdirSync(join(cloned, ".git"), { recursive: true })
    expect(moved("git push", cloned)).toBeUndefined()
    // a call made inside one gives its name to no state, so the worktree it names is the state's
    expect(moved(`git -C ${gone} log`, cloned)?.command).toBe(`git -C ${own} log`)
    expect(moved(`git -C ${cloned} push`)).toBeUndefined()
    // a folder a call goes to that is missing from it stays missing, so the call is not judged
    const call = moved(`cd ${cloned}/none && git -C /gone/repo log`)!
    expect(stillGone(call, home)).toBe(true)
    expect(existsSync(join(cloned, "none"))).toBe(false)
  })

  test("cd, git -C and a folder option to a gone folder take the stand-in clone, keeping the part the clone holds", () => {
    const at = (command: string) => moved(command)?.command
    expect(at("cd /gone/repo && git push")).toBe(`cd ${clone} && git push`)
    expect(at("git -C '/gone/repo/scripts/ops/' log")).toBe(`git -C '${clone}/scripts/ops/' log`)
    expect(at("pushd ~/gone && git --git-dir=/gone/repo/scripts log")).toBe(
      `pushd ${clone} && git --git-dir=${clone}/scripts log`,
    )
    expect(moved("git push", "/gone/repo/scripts/ops")?.cwd).toBe(join(clone, "scripts", "ops"))
  })

  test("a quoted folder ends at its own quote, spaces included, so one that is there is not gone", () => {
    const there = join(DIR, "two words")
    mkdirSync(join(there, "it's; (1)"), { recursive: true })
    for (const command of [
      `cd "${there}" && git push`,
      `git -C '${there}' log`,
      `cd "${there}/it's; (1)"`,
      `bash -c "cd '${there}' && ls"`,
    ])
      expect(moved(command)).toBeUndefined()
    expect(moved('cd "/gone/my repo" && git push')?.command).toBe(`cd "${clone}" && git push`)
    expect(moved(`cd "/gone/it's mine" && git push`)?.command).toBe(`cd "${clone}" && git push`)
    // a path that goes on past its quote or its line, or holds a variable, is not written whole
    expect(moved('cd "/gone/my repo"/x && cd "/gone/my repo/$n"')).toBeUndefined()
    expect(moved('cd "/gone/my\nrepo" && ls')).toBeUndefined()
    // a quoted folder the stand-in lacks is made there, and one still missing is seen
    moved(`cd "${gone}/two words" && ls`)
    expect(existsSync(join(own, "two words"))).toBe(true)
    expect(stillGone({ command: 'cd "/gone/my repo" && ls', cwd: main }, home)).toBe(true)
  })

  test("a bare path ends where its word does, one that holds a variable, a glob or a backslash is none, and each folder option is read", () => {
    const at = (command: string) => moved(command)?.command
    for (const end of ["", " x", "'x", '"x', "`x", ";x", "|x", "&x", "(x", ")x", "<x", ">x"])
      expect(at(`cd /gone/repo${end}`)).toBe(`cd ${clone}${end}`)
    for (const mark of ["$", "*", "?", "{", "}", "[", "]", "\\"])
      expect(at(`cd /gone/re${mark} && ls`)).toBeUndefined()
    for (const mark of ["`", "$", "*", "?", "{", "}", "[", "]", "\\"])
      expect(at(`cd "/gone/re${mark}po" && ls`)).toBeUndefined()
    for (const spelt of ["$HOME", "${HOME}"])
      expect(at(`cd ${spelt}/gone && ls`)).toBe(`cd ${clone} && ls`)
    expect(stillGone({ command: "cd ~ && ls", cwd: main }, "/gone/home")).toBe(true)
    for (const option of ["--cwd ", "--cwd=", "--git-dir ", "--work-tree="])
      expect(at(`git ${option}/gone/repo log`)).toBe(`git ${option}${clone} log`)
    expect(at("abcd /gone/repo && tar-C /gone/repo")).toBeUndefined()
    expect(at('cd "/gone/my repo" && echo "x y"')).toBe(`cd "${clone}" && echo "x y"`)
  })

  test("in a call that goes to the stand-in, and in no other, the main checkout is the stand-in's, a ~ or $HOME spelling climbing out of the home to it", () => {
    const up = relative(home, standin.main)
    expect(resolve(home, up)).toBe(standin.main)
    const rest = `${main}/a ~/code/app/b "$HOME/code/app" ${main}-other/d`
    expect(moved(`ls ${rest}`)).toBeUndefined()
    expect(moved(`cd ~/code/app/.claude/worktrees/gone && ls ${rest}`)).toEqual({
      command: `cd ~/${up}/.claude/worktrees/standin-own && ls ${standin.main}/a ~/${up}/b "$HOME/${up}" ${main}-other/d`,
      cwd: standin.main,
    })
  })

  test("a folder the call goes to that the stand-in lacks, such as node_modules, is made there, so the call is judged", () => {
    const call = moved(`cd ${live}/.next && git push`, join(gone, "node_modules"))!
    expect(stillGone(call, home)).toBe(false)
    expect(existsSync(join(own, "node_modules"))).toBe(true)
    expect(existsSync(join(second, ".next"))).toBe(true)
    expect(existsSync(join(live, ".next"))).toBe(false)
    moved("cd .claude/worktrees/gone/dist && cd $PLAYGROUND_REPO/.claude/worktrees/gone/out && ls")
    expect([existsSync(join(own, "dist")), existsSync(join(own, "out"))]).toEqual([true, true])
  })
})

describe("makeStandin", () => {
  test("each state is a folder of its own on that HEAD, at the sha, with the source's remote-tracking refs and origin, and the source is left as it was", () => {
    const source = join(DIR, "source")
    mkdirSync(source)
    git(source, "init", "-q", "-b", "main")
    writeFileSync(join(source, "a"), "1")
    git(source, "add", "-A")
    git(source, "commit", "-qm", "one")
    const sha = git(source, "rev-parse", "HEAD")
    git(source, "update-ref", "refs/remotes/origin/canary", sha)
    git(source, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/canary")
    const read = () => [
      git(source, "for-each-ref"),
      git(source, "worktree", "list"),
      git(source, "config", "--list", "--local"),
    ]
    const before = read()
    const dir = join(DIR, "scratch")
    mkdirSync(dir)
    const url = "git@example.com:o/r.git"
    const standin = makeStandin({ dir, live: "live/dashboard", sha, source, url })
    // the guard that keeps the live checkout finds the stand-in's
    const env = { HOME: DIR, PLAYGROUND_DATA_DIR: join(DIR, "data") }
    expect(liveCheckout(standin.main, env)).toBe(standin.live)
    expect(git(standin.live, "rev-parse", "HEAD")).toBe(sha)
    for (const [folder, branch] of [
      [standin.main, "main"],
      [standin.main, "canary"],
      ...STATES.map((state) => [standin.others[state], "canary"]),
    ] as [string, string][])
      expect([
        git(folder, "config", `branch.${branch}.remote`),
        git(folder, "config", `branch.${branch}.merge`),
      ]).toEqual(["origin", `refs/heads/${branch}`])
    const heads = { canary: "canary", detached: "HEAD", "own branch": "standin-own" }
    for (const state of STATES)
      for (const at of [standin.worktrees[state], standin.others[state]]) {
        expect([
          git(at, "rev-parse", "--abbrev-ref", "HEAD"),
          git(at, "rev-parse", "HEAD"),
          git(at, "rev-parse", "origin/canary"),
          git(at, "symbolic-ref", "refs/remotes/origin/HEAD"),
          git(at, "remote", "get-url", "origin"),
          git(at, "status", "--porcelain"),
          readFileSync(join(at, "a"), "utf8"),
        ]).toEqual([heads[state], sha, sha, "refs/remotes/origin/canary", url, "", "1"])
      }
    // the second worktree of a call is on each state too, in a folder of its own
    for (const [state, head] of [
      ["own branch", "standin-second"],
      ["canary", "canary"],
      ["detached", "HEAD"],
    ] as const)
      expect([
        git(standin.seconds[state], "rev-parse", "--abbrev-ref", "HEAD"),
        git(standin.seconds[state], "rev-parse", "HEAD"),
      ]).toEqual([head, sha])
    expect(standin.root).toBe(dir)
    for (const state of STATES)
      expect(dirname(git(standin.worktrees[state], "rev-parse", "--git-common-dir"))).toBe(
        standin.main,
      )
    expect(git(standin.main, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main")
    expect(git(standin.main, "status", "--porcelain", "--ignored=no")).toBe("?? .claude/")
    expect(read()).toEqual(before)
  })
})

describe("a live.branch the stand-in holds already", () => {
  test("goes to the live worktree and to no other, whether the main checkout or a state held it", () => {
    const source = join(DIR, "held")
    mkdirSync(source)
    git(source, "init", "-q", "-b", "main")
    git(source, "commit", "-qm", "one", "--allow-empty")
    const sha = git(source, "rev-parse", "HEAD")
    for (const branch of ["main", "canary", "standin-own"]) {
      const dir = join(DIR, `held-${branch}`)
      mkdirSync(dir)
      const standin = makeStandin({ dir, live: branch, sha, source })
      // the first block is the main checkout, which the guard does not count
      const linked = git(standin.main, "worktree", "list", "--porcelain").split("\n\n").slice(1)
      expect(
        linked
          .filter((block) => block.split("\n").includes(`branch refs/heads/${branch}`))
          .map((block) => block.split("\n")[0]),
      ).toEqual([`worktree ${standin.live}`])
    }
  })
})

describe("watched", () => {
  test("git's reads of config, remotes and folders answer alike in every state, and every other program may not", () => {
    for (const argv of [
      "git config --get remote.origin.url",
      "git -C /r ls-remote --heads -- origin",
      "git -c core.quotepath=false remote get-url origin",
      "/usr/bin/git version",
      "git --list-cmds=builtins",
      "git -C /r rev-parse --path-format=absolute --git-common-dir",
    ])
      expect([argv, readsBranch(argv.split(" "))]).toEqual([argv, false])
    for (const argv of [
      "git rev-parse --abbrev-ref HEAD",
      "git -C /r symbolic-ref -q --short HEAD",
      "git branch --show-current",
      "git -C /r log -1",
      "git diff --cached",
      "gh pr view",
      "bun x.ts",
    ])
      expect([argv, readsBranch(argv.split(" "))]).toEqual([argv, true])
  })

  test("says whether what ran may read the branch, through spawn and spawnSync, and puts both back", async () => {
    const { spawn, spawnSync } = Bun
    const quiet = await watched(async () => Bun.spawnSync(["git", "version"]).exitCode)
    expect(quiet).toEqual({ read: false, value: 0 })
    expect((await watched(() => Bun.spawn(["true"]).exited)).read).toBe(true)
    expect((await watched(async () => Bun.spawnSync({ cmd: ["true"] }))).read).toBe(true)
    await expect(watched(() => Promise.reject(new Error("made up")))).rejects.toThrow("made up")
    expect([Bun.spawn, Bun.spawnSync]).toEqual([spawn, spawnSync])
  })
})

const repo = join(import.meta.dir, "../../../..")
const hooks = join(repo, "scripts", "hooks")
// every file the hooks import, their own included
const file = (base: string) =>
  [base, `${base}.ts`, join(base, "index.ts")].find((c) => existsSync(c) && statSync(c).isFile())
const target = (importer: string, spec: string) => {
  if (spec.startsWith(".")) return file(resolve(dirname(importer), spec))
  const pkg = /^@packages\/([^/]+)(?:\/(.+))?$/.exec(spec)
  if (pkg) return file(join(repo, "packages", pkg[1]!, "src", pkg[2] ?? "index"))
  const own = /^@\/(.+)$/.exec(spec)
  const home = /^(.*\/packages\/[^/]+)\//.exec(importer)?.[1]
  return own && home ? file(join(home, "src", own[1]!)) : undefined
}
const transpiler = new Bun.Transpiler({ loader: "ts" })
const graph = (path: string, seen: Set<string>) => {
  if (seen.has(path)) return seen
  seen.add(path)
  for (const { path: spec } of transpiler.scanImports(readFileSync(path, "utf8"))) {
    const found = target(path, spec)
    if (found) graph(found, seen)
  }
  return seen
}
const reached = new Set<string>()
for (const name of new Bun.Glob("*.ts").scanSync(hooks)) graph(join(hooks, name), reached)

describe("READS_HEAD_FILES", () => {
  // a path to HEAD, a ref or the index, built or written out, since watched() sees programs and no file's read
  const STATE =
    /(?:join|resolve)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?["'`](?:[^"'`\s]*\/)?(?:FETCH_HEAD|HEAD|MERGE_HEAD|ORIG_HEAD|index|packed-refs|refs(?:\/[^"'`\s]*)?)["'`]\s*[,)]|(?<!refs\/remotes\/)\$\{[^}]*\}\/(?:[^`\s]*\/)?(?:HEAD|packed-refs|refs\/heads[^`\s]*|\.git\/index)`|(?:readFile\w*|Bun\.file)\([^\n]*(?:\/HEAD\b|packed-refs|\.git\/(?:index|refs))/
  // each file that reads one for a verdict, with the function that does: a hook that imports it gets every state
  const READERS: Record<string, string> = { "scripts/hooks/no-main-checkout.ts": "liveCheckout" }
  // each file whose read answers alike in every state, with why
  const ALIKE: Record<string, string> = {
    "packages/settings/src/extensions.ts":
      "the time an extension's checkout in the data folder last fetched, which is no checkout of the stand-in",
  }
  test("every file the hooks import that reads a HEAD, a ref or the index is placed, or is named here", () => {
    const reading = [...reached]
      .filter((path) => STATE.test(readFileSync(path, "utf8")))
      .map((path) => relative(repo, path))
    expect(reading.toSorted()).toEqual(Object.keys({ ...ALIKE, ...READERS }).toSorted())
  })

  test("every hook that imports such a reader, its own file's too, gets every state, and guards, which runs them all", () => {
    const using = Object.entries(READERS).flatMap(([at, reader]) => {
      const own = at.split("/").at(-1)!.replace(/\.ts$/, "")
      const imported = new RegExp(`import \\{[^}]*\\b${reader}\\b[^}]*\\} from "\\./${own}"`)
      return [
        own,
        ...[...new Bun.Glob("*.ts").scanSync(hooks)]
          .filter((name) => imported.test(readFileSync(join(hooks, name), "utf8")))
          .map((name) => name.replace(/\.ts$/, "")),
      ]
    })
    expect(READS_HEAD_FILES.toSorted()).toEqual([...new Set(["guards", ...using])].toSorted())
  })
})

describe("the hooks' programs", () => {
  // the files that start one through node:child_process, none of which reads a branch
  const ALIKE = [
    "packages/env/src/gaps.ts",
    "packages/settings/src/keychain.ts",
    "packages/settings/src/reviewers.ts",
  ]
  const PAST =
    /from "(?:node:)?child_process"|import\(\s*["'](?:node:)?child_process|import \{[^}]*(?:\$|spawn)[^}]*\} from "bun"|\{[^}]*spawn[^}]*\} = Bun\b|[=(,:]\s*Bun\.spawn(?:Sync)?\b(?!\s*[(.'])|Bun\.\$/

  test("no file the hooks import starts one past Bun.spawn and Bun.spawnSync as they are called, where watched() sees each, but for those named here", () => {
    const past = [...reached]
      .filter((path) => PAST.test(readFileSync(path, "utf8")))
      .map((path) => relative(repo, path))
    expect(past.filter((path) => !ALIKE.includes(path))).toEqual([])
  })

  test("a Worker, where watched() sees no program, is started by a guard judged in this thread alone", () => {
    const working = [...new Bun.Glob("*.ts").scanSync(hooks)]
      .filter((name) => readFileSync(join(hooks, name), "utf8").includes("new Worker("))
      .map((name) => name.replace(/\.ts$/, ""))
    expect(working.filter((name) => !IN_THREAD.includes(name))).toEqual([])
  })
})
