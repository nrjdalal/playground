import { type Group } from "./_shared"

// #3622: a program script runs after its file or in its -c text, and one GNU parallel runs from its template or its input; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-kill-by-name"],
    rows: () => [
      ["a kill by name script runs after its file", "script -q /dev/null pkill node"],
      ["a kill by name script runs after its file and a --", "script -q /dev/null -- pkill node"],
      ["a kill by name in script's -c text", "script -c 'pkill node'"],
      ["a kill by name in script's -c text in a cluster", "script -qc 'pkill node' /dev/null"],
      [
        "a kill by name in script's long command option attached",
        "script --command='pkill node' /dev/null",
      ],
      ["a kill by name parallel's template runs", "parallel pkill ::: node"],
      [
        "a kill by name in parallel's template with a replacement string",
        "parallel 'pkill {}' ::: node",
      ],
      ["a kill by name parallel runs after a jobs option", "parallel -j 2 pkill ::: node"],
    ],
  },
  {
    folders: ["checkout"],
    guards: ["no-hidden-program"],
    rows: () => [
      ["a program in a variable script runs", 'script -q /dev/null "$X"'],
      ["a program in a variable parallel runs", 'parallel "$X" ::: a'],
      ["a program parallel takes from its inputs", "parallel ::: 'pkill node'"],
      ["a program parallel puts in place of its replacement string", "parallel {} ::: pkill"],
    ],
  },
  {
    folders: ["checkout"],
    guards: ["no-desktop-owner-app"],
    rows: () => [
      [
        "the tool script runs after its file",
        "script -q /dev/null agent-desktop click @s1:e2 --headed",
      ],
      ["the tool parallel's template runs", "parallel agent-desktop click --headed ::: @s1:e2"],
    ],
  },
]
