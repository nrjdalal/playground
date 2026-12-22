import { type Group } from "./_shared"

// The forms the review of this file's source found refused; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout", "home"],
    guards: ["no-ours-merge"],
    rows: () => [
      ["a save of core.hooksPath", "git config core.hooksPath /dev/null"],
      ["a global save of core.hooksPath", "git config --global core.hooksPath /dev/null"],
      ["a save of a lone dash as core.hooksPath", "git config core.hooksPath -"],
      ["a global save of a lone dash as core.hooksPath", "git config --global core.hooksPath -"],
      [
        "a save past an abbreviated --comment taking --unset as its value",
        "git config --comm --unset core.hooksPath /tmp/p",
      ],
      [
        "a set past an abbreviated --value taking --unset as its value",
        "git config set --valu --unset core.hooksPath /tmp/p",
      ],
      [
        "a save past an abbreviated --comment taking --get as its value",
        "git config --comme --get core.hooksPath /tmp/p",
      ],
      ["a section renamed to core", "git config --rename-section zz core"],
      ["a section renamed to core by the subcommand", "git config rename-section zz core"],
      ["a section renamed to core by an abbreviation", "git config --ren zz CORE"],
      [
        "a section renamed to core by a brace list with an empty member",
        "bash -c 'git config --rename-section zz {core,}'",
      ],
      ["a key spelled with a brace sequence", "git config core.hooks{P..P}ath /dev/null"],
      [
        "a section renamed to core behind an unread scope word",
        'git config "$(echo --local)" --rename-section zz core',
      ],
      [
        "a key spelled with a brace sequence behind a substitution",
        'git config "$(echo --local)" core.hooks{P..P}ath /dev/null',
      ],
      [
        "a key spelled with a brace sequence behind an unread variable",
        "git config $X core.hooks{P..P}ath /dev/null",
      ],
      [
        "a save past an unread word that may take --unset as its value",
        'git config "$(echo --comment)" --unset core.hooksPath /tmp/p',
      ],
      [
        "a save past an unread word with the key spelled by a hex escape",
        "git config \"$(echo --comment)\" --unset $'core.hooks\\x50ath' /tmp/p",
      ],
      [
        "a save past an unread word with the key spelled by an octal escape",
        "git config \"$(echo --comment)\" --unset $'core.hooks\\120ath' /tmp/p",
      ],
    ],
  },
]
