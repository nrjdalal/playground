import type { Group } from "./_shared"

const R = "gh pr comment 12 -R qmarsh/demo"

// A script the line writes through a variable it sets, then runs through that variable, for each other hook that holds a steady variable, since record() in shell.ts, which every hook that holds one shares, now holds a write's target; a form canary passes for a hook too waits on #3630's reader, so that hook leaves it out, and no-roster-write, which canary passes all three for, has no group
const SH = "a redirect through the variable, fed to sh"
const BASH = "tee through the variable, fed to bash"
const SOURCED = "a heredoc through the variable, sourced"
const ranThrough = (script: string, forms: string[]): [string, string][] =>
  (
    [
      [SH, `B=/tmp/pg-3627.sh; echo '${script}' > "$B"; sh < "$B"`],
      [BASH, `B=/tmp/pg-3627.sh; echo '${script}' | tee "$B"; bash < "$B"`],
      [SOURCED, `B=/tmp/pg-3627.sh; cat > "$B" <<'EOF'\n${script}\nEOF\nsource "$B"`],
    ] as [string, string][]
  ).filter(([what]) => forms.includes(what))

// The forms the review of #3627 found: a body file the line writes the word into through the variable it then names, refused once the write is read, and a script written and run the same way for the other hooks that hold a steady variable; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-release-comment"],
    rows: ({ HOME }) => {
      const F = `${HOME}/peer-check.sh`
      return [
        ["a redirect through the variable", `B=${F}; echo release > "$B"; ${R} --body-file "$B"`],
        [
          "an appending redirect through the variable",
          `B=${F}; echo release >> "$B"; ${R} --body-file "$B"`,
        ],
        ["tee through the variable", `B=${F}; echo release | tee "$B"; ${R} --body-file "$B"`],
        [
          "a heredoc through the variable",
          `B=${F}; cat > "$B" <<'EOF'\nrelease\nEOF\n${R} -F "$B"`,
        ],
        ["an && chain through the variable", `B=${F} && echo release > "$B" && ${R} -F "$B"`],
        [
          "a redirect through a variable folder",
          `D=${HOME}; echo release > "$D/peer-check.sh"; ${R} -F "$D/peer-check.sh"`,
        ],
      ]
    },
  },
  {
    folders: ["tmp"],
    guards: ["no-extensions-write"],
    rows: ({ LIST }) => ranThrough(`touch ${LIST}`, [SH, BASH, SOURCED]),
  },
  {
    folders: ["glm repo"],
    guards: ["no-glm-heavy-path"],
    rows: () => ranThrough("playground dm send hi", [SOURCED]),
  },
  {
    folders: ["main checkout"],
    guards: ["no-main-checkout"],
    rows: () => ranThrough("git commit --allow-empty -m x", [SH, BASH]),
  },
]
