import { type Group, NEVER_MADE } from "./_shared"

// #4127: an inline script's regex reads as code only where the script does nothing but test with it and starts no program, so each row holds one of those broken, or a real write beside a regex that reads as code; rows are data, as refused-forms.ts says.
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
        "a regex in a const the script also prints",
        `node -e 'const re = /^h.*/; console.log(re.test("a"), [re].join())'`,
      ],
      [
        "a regex in a const read as its source on the next line",
        `node -e 'const re = /^h.*/\n["source"]; console.log([re].join())'`,
      ],
      [
        "a regex in a var, which the global object holds",
        `node -e 'var re = /^h.*/; console.log(re.test("a"), [1].join())'`,
      ],
      [
        "a tested regex whose body is a removal of the home",
        `node -e 'const f = () => /^.*; rm $HOME;/.test("a"); console.log([f].join())'`,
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
