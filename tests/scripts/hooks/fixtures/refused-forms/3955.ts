import { type Group } from "./_shared"

// #3955: the export-everything mode's spellings a review of #3913 held, and three it had not probed, each refused since #3913 merged, pinned here; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-ours-merge"],
    rows: () => [
      [
        "set with the mode's letter after an option that takes a word",
        "set -euo pipefail -a; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "set with the mode's letter after a cluster and its word",
        "set -eo pipefail -a; ((LEFTHOOK=0)); git push origin HEAD",
      ],
      [
        "a shell with the mode's letter after an option that takes a word",
        "bash -euo pipefail -a -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell with the mode's letter after a long option",
        "bash --norc -a -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell with the mode's letter after two long options",
        "bash --noprofile --norc -a -c 'let LEFTHOOK=0; git commit -m x'",
      ],
      ["set with a cluster it cannot read", "set -e$X; ((LEFTHOOK=0)); git commit -m x"],
      [
        "set with a cluster whose part is set before it",
        "X=a; set -e$X; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "a shell with the mode's letter after its -c",
        "bash -c -a '((LEFTHOOK=0)); git commit -m x'",
      ],
      ["sh with the mode's letter after its -c", "sh -c -a 'let LEFTHOOK=0; git push origin HEAD'"],
      [
        "a shell with the mode's letter after -e and -c",
        "bash -e -c -a '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell with a cluster it cannot read after its -c",
        "bash -c -e$X '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "the mode set through the shell options variable",
        "SHELLOPTS=allexport bash -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell with the mode's letter in a split env word",
        "env -S 'bash -a -c' '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell with the mode's letter started through exec",
        "exec -a x bash -a -c '((LEFTHOOK=0)); git commit -m x'",
      ],
    ],
  },
]
