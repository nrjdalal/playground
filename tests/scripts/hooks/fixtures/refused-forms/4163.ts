import { type Group } from "./_shared"

// #4163: the export-everything mode turned on by a key of zsh's options parameter, which zsh reads as an option's name; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-ours-merge"],
    rows: () => [
      [
        "an options key with underscores",
        "options[all_export]=on; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options key negated, set to off",
        "options[no_all_export]=off; ((LEFTHOOK=0)); git commit -m x",
      ],
      ["an options key in capitals", "options[ALLEXPORT]=on; ((LEFTHOOK=0)); git commit -m x"],
      [
        "an options key in capitals with underscores",
        "options[ALL_EXPORT]=on; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options key set to a value the hook cannot read",
        "options[all_export]=$v; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options list extended with underscores",
        "options+=(all_export on); ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options list extended with the negated name off",
        "options+=(NO_all_export off); ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options list extended by element",
        "options+=([all_export]=on); ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options list set whole",
        "options=(${(kv)options} all_export on); ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options list set whole by set -A",
        "set -A options ${(kv)options} all_export on; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options key an expansion assigns",
        ": ${options[all_export]::=on}; ((LEFTHOOK=0)); git commit -m x",
      ],
      [
        "an options key an expansion assigns when it is empty",
        ": ${options[all_export]:=on}; ((LEFTHOOK=0)); git commit -m x",
      ],
      ["an options key added to", "options[all_export]+=on; ((LEFTHOOK=0)); git commit -m x"],
      ["an options key in quotes", "options['all_export']=on; ((LEFTHOOK=0)); git commit -m x"],
      [
        "an options key an expansion assigns inside another key's",
        ": ${options[beep]::=${options[all_export]::=on}}; ((LEFTHOOK=0)); git commit -m x",
      ],
    ],
  },
]
