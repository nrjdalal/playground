import { type Group, NEVER_MADE } from "./_shared"

// #4127: an inline script's regex reads as code only where the script does nothing but test with it and has no means to write, so each row holds one of those broken, or a real write beside a regex that reads as code; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["process worktree"],
    guards: ["no-extensions-write"],
    rows: () => [
      [
        "a write into the root beside a tested regex",
        `bun -e 'const ok = ["a"].filter((l) => /^h.*/.test(l)).join(); await Bun.write(process.env.HOME + "/.playground/extensions/.no-such-folder", ok)'`,
      ],
      [
        "a removal of the root beside a tested regex",
        `bun -e 'const ok = ["a"].filter((l) => /^h.*/.test(l)).join(); require("fs").rmdirSync("${NEVER_MADE}")'`,
      ],
      [
        "a shell removal beside a tested regex",
        `node -e 'const ok = /^h.*/.test("a"); [1].join(); require("child_process").execSync("rm ${NEVER_MADE}")'`,
      ],
      [
        "a tested regex naming the root",
        `bun -e 'console.log(["a"].filter((l) => /^.*\\/.playground\\/extensions/.test(l)).join())'`,
      ],
      [
        "a tested regex holding a tilde",
        `bun -e 'console.log(["a"].filter((l) => /^h.*~/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script that starts a program",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); Bun.spawnSync(["ls"])'`,
      ],
      [
        "a tested regex in a script using bun's shell",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); await Bun.$\`ls\`'`,
      ],
      [
        "a tested regex in a script requiring a module by a built name",
        `node -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); require("child_" + "process")'`,
      ],
      [
        "a tested regex in a script naming a member of Bun at run time",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); Bun["sp" + "awn"](["ls"])'`,
      ],
      [
        "a tested regex in a script changing what test gives",
        `node -e 'RegExp.prototype.test = function () { return String(this) }; console.log(["a"].map((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script that names a member by a held name",
        `bun -e 'const k = "a"; console.log([{ a: "b" }[k]].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script that destructures a held name",
        `bun -e 'const k = "a"; const { [k]: v } = { a: "b" }; console.log([v].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script that names a member of a variable named of",
        `node -e 'const of = { a: "b" }, k = "a"; const v = of [k]; console.log([v].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script that names the RegExp object",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join(), RegExp.name)'`,
      ],
      [
        "a tested regex in a script that removes a path it builds from a plain string",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const p = "no-such-folder".split("-"); require("fs").rmdirSync("/" + p.join("/"))'`,
      ],
      [
        "a tested regex in a script that writes a function's text",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const f = () => /^h.*/.test("a"); await Bun.write("/no-such-folder/x", [f].join())'`,
      ],
      [
        "a tested regex in a script that removes a file bun reads",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); await Bun.file("/no-such-folder/x").delete()'`,
      ],
      [
        "a tested regex in a script that holds a file of bun's",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const f = Bun.file("/no-such-folder/x"); f.name'`,
      ],
      [
        "a tested regex in a script that hands a read its options",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); require("fs").readFileSync("/no-such-folder/x", { flag: "r" })'`,
      ],
      [
        "a tested regex in a script that hands a read its options past an escaped quote",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); require("fs").readFileSync("/no-such-folder/x" + "\\"", { flag: "r" }); String("\\"")'`,
      ],
      [
        "a tested regex in a script piped into a program that acts on what it reads",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())' | git apply --check`,
      ],
      [
        "a tested regex in a script piped into a reader",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())' | head -5`,
      ],
      [
        "a tested regex in a script after a cd",
        `cd /tmp && bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script run in the background",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())' &`,
      ],
      [
        "a tested regex in a script ahead of a second command",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())'; git grep -n x | head`,
      ],
      [
        "a tested regex in a script whose program loads another file first",
        `bun -r /no-such-folder/a.ts -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script whose program a variable gives options",
        `BUN_OPTIONS="--preload /no-such-folder/a.ts" bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script another program starts",
        `time -o /no-such-folder/a bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a script printed to a file the same call runs",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())' > /no-such-folder/a; sh /no-such-folder/a`,
      ],
      [
        "a tested regex in a script that hands a read a spread",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const a = ["/no-such-folder/x"]; require("fs").readFileSync(...a)'`,
      ],
      [
        "a tested regex in a script that starts code inside a read's argument",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); await Bun.file(eval("1")).text()'`,
      ],
      [
        "a tested regex in a script that holds a whole module",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const fs = require("fs"); fs.existsSync("/no-such-folder")'`,
      ],
      [
        "a tested regex in a script that imports a module at run time",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); await import("node:os")'`,
      ],
      [
        "a tested regex in a script that makes a network call",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); await fetch("http://127.0.0.1:1")'`,
      ],
      [
        "a tested regex in a script that runs text as code",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); eval("1")'`,
      ],
      [
        "a tested regex in a script that names a constructor",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); [].filter.constructor("1")()'`,
      ],
      [
        "a tested regex in a script that takes a constructor from a listed module",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const C = require("path").constructor; C.name'`,
      ],
      [
        "a tested regex in a script that names a member of process off the list",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); process.report'`,
      ],
      [
        "a tested regex in a script that copies members onto an object",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); Object.assign({}, { a: 1 })'`,
      ],
      [
        "a tested regex in a script that defines a member",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); Object.defineProperty({}, "a", { value: 1 })'`,
      ],
      [
        "a tested regex in a script that names a member past a comment",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const o = { a: 1 }, k = "a"; o //,\n[k]'`,
      ],
      [
        "a tested regex in a script that names a member by an optional chain",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const o = { a: 1 }, k = "a"; o?.[k]'`,
      ],
      [
        "a tested regex in a script that spells a constructor with an escape",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); [].filter.constr\\u0075ctor("1")()'`,
      ],
      [
        "a tested regex in a script that names a member of a variable whose name ends in a keyword",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); const éin = { a: 1 }, k = "a"; éin [k]'`,
      ],
      [
        "a tested regex in a script that names a module node holds as a global",
        `node -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); fs.existsSync("/no-such-folder")'`,
      ],
      [
        "a tested regex in a script that names a module bun holds as a global",
        `bun -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); sqlite.name'`,
      ],
      [
        "a tested regex in a script that reads the global object as this",
        `node -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join()); Object.keys(this)'`,
      ],
      [
        "a tested regex in a node -e with an import, which the hook's parser does not take",
        `node -e 'import fs from "node:fs"; console.log(["a"].filter((l) => /^h.*/.test(l)).join())'`,
      ],
      [
        "a tested regex in a substitution",
        `echo "$(node -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())')"`,
      ],
      [
        "a tested regex piped into a root shell",
        `node -e 'console.log(["a"].filter((l) => /^h.*/.test(l)).join())' | sudo -s`,
      ],
      [
        "ext put of a list whose file is unread",
        'playground ext put me list x "$F" --reason "why"',
      ],
      ["ext put of an unread kind", 'playground ext put me "$K" x /tmp/a.json --reason "why"'],
      ["a remover written to an unread path", `echo 'rm -r ${NEVER_MADE}' > "$S/a.sh"`],
      [
        "a removal the regex scan reads as a regex: a division after a line comment ending in a comma, in a program that joins",
        'bun -e \'[1].join(); let a = 4 //,\n / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: the same with no join",
        'bun -e \'let a = 4 //,\n / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: a member named return after a block comment",
        'bun -e \'const o = { return: 4 }; o./*x*/return / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: a non-null ! after a block comment",
        'bun -e \'let x = 4; x/**/! / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: a non-null ! after a non-ASCII name",
        'bun -e \'let é = 4; é! / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: a non-ASCII name ending in a keyword",
        'bun -e \'let éin = 4; éin / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: a const spelled in a line comment",
        'bun -e \'let x = 4; x //; const r =\n / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })() /\n 2\'',
      ],
      [
        "a removal the regex scan reads as a regex: a cast to void",
        'bun -e \'let a = 4; a as void / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: a non-null ! after a kept regex",
        'bun -e \'/~/! / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
      [
        "a removal the regex scan reads as a regex: JSX text",
        'bun -e \'const f = () => <a>, / {(() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })()} /.test( </a>; f()\'',
      ],
      [
        "a removal the regex scan reads as a regex: a nested template's text",
        'bun -e \'`${`=/`}`; (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); `/.test(`; "`"; // "\'',
      ],
      [
        "a removal the regex scan reads as a regex: a division of node's variable named await",
        'node -e \'globalThis.await = 4; await //,\n / (() => { for (const p of [ "../../../../../.no-such-folder*/x" ]) require("fs").rmSync( p , { recursive: true }) })(); /.test(1)/\'',
      ],
    ],
  },
]
