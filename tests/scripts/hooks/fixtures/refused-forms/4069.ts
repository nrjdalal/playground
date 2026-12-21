import { type Group } from "./_shared"

// #4069: spellings of the export-everything mode that stay refused once its word inside a branch, folder or message is a name; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-ours-merge"],
    rows: () => [
      [
        "a shell started with the mode's long option",
        "zsh --allexport -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell started with the mode's long option in capitals",
        "zsh --ALLEXPORT -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell started with an option, then the mode's long option",
        "zsh -x --allexport -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell started with another option, then the mode's long option",
        "zsh -f --allexport -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "setopt with the name attached by underscores",
        "setopt all_export; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "set -o with the name in single quotes",
        "set -o 'allexport'; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "set -o with the name in a $'' string",
        "set -o $'allexport'; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "set -o with the name in a default expansion",
        "set -o ${x:-allexport}; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "set -o with the name and a redirection attached",
        "set -o allexport>/dev/null; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "setopt with the name and a redirection attached",
        "setopt allexport>/dev/null; ((LEFTHOOK=0)); git commit -m x",
      ],
      ["zsh's options array set by key", "options[allexport]=on; ((LEFTHOOK=0)); git commit -m x"],
      ["zsh's options array extended", "options+=(allexport on); ((LEFTHOOK=0)); git commit -m x"],
      ["shopt -os of the mode", "shopt -os allexport; ((LEFTHOOK=0)); git commit -m x"],
      ["shopt -o -s of the mode", "shopt -o -s allexport; ((LEFTHOOK=0)); git commit -m x"],
      [
        "set with an option cluster ending in o and x",
        "set -ox allexport; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "a shell started with an option cluster ending in o and x",
        "bash -ox allexport -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      ["unsetopt of the negated name", "unsetopt noallexport; ((LEFTHOOK=0)); git commit -m x"],
      [
        "unsetopt of the negated name with underscores",
        "unsetopt no_all_export; ((LEFTHOOK=0)); git commit -m x",
      ],
      ["set +o of the negated name", "set +o noallexport; ((LEFTHOOK=0)); git commit -m x"],
      [
        "a shell started with +o of the negated name",
        "zsh +o noallexport -c '((LEFTHOOK=0)); git commit -m x'",
      ],
      [
        "a shell started with the long option spelt with hyphens",
        "zsh --all-export -c '((LEFTHOOK=0)); git commit -m x'",
      ],
    ],
  },
]
