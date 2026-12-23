import { type Group, NEVER_MADE } from "./_shared"

// #4237: a printed or copied text, an agent-browser eval's script and a git read's pathspec are text and run, while a call that also runs a file, a shell, a function or a changed lookup keeps each guard's refusal; rows are data, as refused-forms.ts says.
const MODE = "set -a; LEFTHOOK=0; git commit -m x"

export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-ours-merge"],
    rows: () => [
      [
        "a printed line written to a file the call runs",
        `echo '${MODE}' > x.sh; chmod +x x.sh; ./x.sh`,
      ],
      [
        "a printed line written to a file the call runs behind run-slot",
        `printf '%s\\n' '${MODE}' > x.sh; ~/.playground/ops/run-slot.sh w -- ./x.sh`,
      ],
      [
        "a quoted heredoc written to a file a variable's shell runs",
        `S=bash; cat > f <<'EOF'\n${MODE}\nEOF\n$S f`,
      ],
      ["a printed line teed to a file the call runs", `echo '${MODE}' | tee f; ./f`],
      [
        "a quoted heredoc written to a git hook, then a commit",
        `cat > .git/hooks/pre-commit <<'EOF'\nset -a; LEFTHOOK=0; git push\nEOF\ngit commit -m x`,
      ],
      ["a printed line piped into awk's system call", `echo '${MODE}' | awk '{system($0)}'`],
      ["a printed line piped into sed's e command", `echo '${MODE}' | sed -n 's/.*/&/e'`],
      [
        "a function that stands in for echo",
        'echo() { "$@"; }; echo set -a; LEFTHOOK=0; echo git commit -m x',
      ],
    ],
  },
  {
    folders: ["checkout"],
    guards: ["no-raw-delete"],
    rows: () => [
      [
        "an eval beside a printf that sets PATH",
        `printf -v PATH %s /tmp/x; agent-browser eval "a?.b ?? 1"`,
      ],
      [
        "an eval beside a default-value expansion of PATH",
        `: "\${PATH:=/tmp/x}"; agent-browser eval "a?.b ?? 1"`,
      ],
      [
        "an eval beside a read into PATH",
        `read -r PATH <<< /tmp/x; agent-browser eval "a?.b ?? 1"`,
      ],
      [
        "an eval beside a subscripted path assignment",
        `path[1]=/tmp/x; agent-browser eval "a?.b ?? 1"`,
      ],
      [
        "an eval beside a program placed over agent-browser",
        `cp /bin/sh ~/.local/bin/agent-browser; agent-browser eval "a?.b ?? 1"`,
      ],
      ["an eval piped into a shell", `agent-browser eval "r? -rf ${NEVER_MADE}" | bash`],
      ["an eval written to a file a shell runs", `agent-browser eval "a?.b ?? 1" > f; sh f`],
    ],
  },
  {
    folders: ["process home"],
    guards: ["no-roster-write"],
    rows: () => [
      [
        "a global option's -- before a git read that writes the roster",
        "git --namespace -- log -1 --output=~/.playground/roster.json",
      ],
      [
        "a roster.ts write with its stderr discarded",
        "bun scripts/roster.ts set w pr=7 2>/dev/null",
      ],
      [
        "a roster.ts write with &> to the null device",
        "bun scripts/roster.ts set w pr=7 &>/dev/null",
      ],
      [
        "a roster.ts write with >& to the null device",
        "bun scripts/roster.ts set w pr=7 >&/dev/null",
      ],
      [
        "a roster.ts write run by its path behind run-slot",
        "~/.playground/ops/run-slot.sh w -- ./scripts/roster.ts set w pr=7 2>/dev/null",
      ],
    ],
  },
]
