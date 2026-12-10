import { homedir } from "node:os"

import type { Group } from "./_shared"

// The forms #3443 names: a -c script handed the roster in a parameter it spells as zsh or fish does, read through the closed list of spellings, and one it spells off that list or under a shell that binds none, refused as unread; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["process tmp"],
    guards: ["no-roster-write"],
    rows: () => [
      [
        "zsh's unbraced $~1, a redirect onto the roster",
        `zsh -c 'echo x > $~1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's braced ${~1}, a forced removal of the roster",
        `zsh -c 'rm -f \${~1}' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $=1, a forced removal of the roster",
        `zsh -c 'rm -f $=1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $^1, a redirect onto the roster",
        `zsh -c 'echo x > $^1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $=1 splitting a bound word that holds a blank, a forced removal of the roster",
        `zsh -c 'rm -f $=1' _ '/tmp/a ${homedir()}/.playground/roster.json'`,
      ],
      [
        "zsh's $~1 globbing a bound word that holds a blank, a forced removal of the roster",
        `zsh -c 'rm -f $~1' _ '/tmp/a ${homedir()}/.playground/roster.json'`,
      ],
      [
        "zsh's $=1 on a bound word that holds a glob character, a forced removal of the roster",
        `zsh -c 'rm -f $=1' _ '${homedir()}/.playground/roster.js?n'`,
      ],
      [
        "zsh's $~1 globbing a bound word that holds a glob character, a forced removal of the roster",
        `zsh -c 'rm -f $~1' _ '${homedir()}/.playground/roster.js?n'`,
      ],
      [
        "fish's $argv[1], a redirect onto the roster",
        `fish -c 'echo x > $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[2], a forced removal of the roster",
        `fish -c 'rm -f $argv[2]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's bare $argv, a forced removal of the roster",
        `fish -c 'rm -f $argv' ${homedir()}/.playground/roster.json`,
      ],
      [
        "csh's $argv[1], a shell whose parameters the reader binds none of, a forced removal of the roster",
        `csh -c 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "tcsh's $1, a shell whose parameters the reader binds none of, a redirect onto the roster",
        `tcsh -c 'echo x > $1' ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's ${(e)1}, a spelling off the closed list, a forced removal of the roster",
        `zsh -c 'rm -f \${(e)1}' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $#1, a spelling off the closed list, a forced removal beside the roster's word",
        `zsh -c 'rm -f $#1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $+1, a spelling off the closed list, a forced removal beside the roster's word",
        `zsh -c 'rm -f $+1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[-1], an index off the closed list, a forced removal of the roster",
        `fish -c 'rm -f $argv[-1]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[1..2], a range off the closed list, a forced removal of the roster",
        `fish -c 'rm -f $argv[1..2]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[$i], an index off the closed list, a forced removal of the roster",
        `fish -c 'set i 2; rm -f $argv[$i]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
    ],
  },
]
