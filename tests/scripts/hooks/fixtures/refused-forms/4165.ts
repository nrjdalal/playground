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
      [
        "setopt on the line after a cluster of letters ending in o",
        "ls -lo\nsetopt ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt as the word after a wrapper's cluster of letters ending in o",
        "env -lo setopt ALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "the name after a +o that another cluster takes as its word",
        "set -o +o allexport; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "the name as the word after a cluster of two o letters",
        "set -xoo ALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt on the line after a cluster holding a digit",
        "ls -1o\nsetopt ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt on the line after a cluster of a letter and a digit",
        "ls -l1o\nsetopt ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "unsetopt of the negated name on the line after a cluster holding a digit",
        "ls -1o\nunsetopt NO_ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "SHELLOPTS on the line after a cluster holding a digit",
        "ls -1o\nSHELLOPTS=all_export zsh -c 'x'\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt as the word after a wrapper's cluster holding a digit",
        "env -1o setopt ALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt a line after an unsetopt of another mode, past a cluster",
        "ls -lo\nunsetopt beep\nsetopt ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "SHELLOPTS a line after a setopt of another mode, past a cluster",
        "ls -lo\nsetopt beep\nSHELLOPTS=all_export bash -c x\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "unsetopt of the negated name a line after a setopt, past a cluster",
        "ls -lo\nsetopt beep\nunsetopt NO_ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "a cluster and the name a line after an unsetopt, past a cluster",
        "ls -lo\nunsetopt beep\nset -lo ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt a line after an unsetopt of another mode",
        "unsetopt beep\nsetopt ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "unsetopt of the negated name a line after a setopt of another mode",
        "setopt beep\nunsetopt NO_ALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "the name attached to -o a line after a setopt of another mode",
        "setopt beep\nset -oALL_EXPORT\n((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "a setopt that takes the word unsetopt ahead of the name",
        "setopt unsetopt ALL_EXPORT; ((LEFTHOOK=0)); git commit -m x",
      ],
    ],
  },
]
