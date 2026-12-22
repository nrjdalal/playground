import { type Group } from "./_shared"

// #4165: the export-everything mode's name attached to the o of an option cluster; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-ours-merge"],
    rows: () => [
      [
        "bash's set with the name attached to -o",
        "set -oallexport; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the name attached to -o in capitals",
        "set -oALLEXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the name attached to -o in capitals, ahead of a redirect",
        "set -oALLEXPORT>x; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the name attached to -o with underscores",
        "set -oall_export; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the name attached to a longer cluster",
        "set -xoALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the name attached to a cluster holding a digit",
        "set -1oALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the name as the word after a cluster holding a digit",
        "set -1o ALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh's set with the negated name attached to +o",
        "set +ono_all_export; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "zsh started with the name attached to -o in capitals",
        "zsh -oALLEXPORT -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "zsh started with the name attached to -o with underscores",
        "zsh -foall_export -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "zsh started with the negated name attached to +o",
        "zsh +ono_all_export -c '((LEFTHOOK=0)); git commit -m x'",
      ],
    ],
  },
]
