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
    ],
  },
]
