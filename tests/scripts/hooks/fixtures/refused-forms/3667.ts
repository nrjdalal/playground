import { type Group } from "./_shared"

// The bunx --cwd line that runs turbo in a worktree from the main checkout passes alone and in plain words; each form here stands beside it and can take the tool back to the main checkout. Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["main checkout"],
    guards: ["no-main-checkout"],
    rows: ({ MAIN }) => {
      const call = `bunx --cwd ${MAIN}/.claude/worktrees/a turbo run build`
      return [
        ["a word from a variable", `${call} "$X"`],
        ["a word from a substitution", `${call} $(echo --cwd=${MAIN})`],
        ["words xargs adds", `echo --cwd=${MAIN} | xargs ${call}`],
        ["a word xargs replaces", `echo --cwd=${MAIN} | xargs -I{} ${call} {}`],
        ["a glob", `${call} --cw*`],
        ["a variable git reads", `GIT_DIR=.git ${call}`],
        ["a function by bunx's name", `bunx() { command bunx "$@" --cwd ${MAIN}; }; ${call}`],
        ["a cache folder in the main checkout", `${call} --cache-dir=${MAIN}/.turbo`],
        ["a cache folder up from the worktree", `${call} --cache-dir ../../../.turbo`],
        ["a cache folder up from it by quotes", `${call} --cache-dir .'./'.'./'.'./'.turbo`],
        ["a profile up from it by quotes", `${call} --profile=.''./.''./.''./p.json`],
        ["a pipe after it", `${call} | tail -1`],
      ]
    },
  },
]
