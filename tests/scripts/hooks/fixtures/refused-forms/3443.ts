import { homedir } from "node:os"

import type { Group } from "./_shared"

// The forms #3443 names and those its review found: a shell's script that may write, handed the roster in a word any spelling of a parameter may read, refused, failing closed; rows are data, as refused-forms.ts says.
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
        "tcsh's $1, a shell whose parameters the reader binds none of, a redirect onto the roster",
        `tcsh -c 'echo x > $1' ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's ${(e)1}, a spelling the reader leaves unread, a forced removal of the roster",
        `zsh -c 'rm -f \${(e)1}' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $#1, a spelling the reader leaves unread, a forced removal beside the roster's word",
        `zsh -c 'rm -f $#1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $+1, a spelling the reader leaves unread, a forced removal beside the roster's word",
        `zsh -c 'rm -f $+1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[-1], an index the reader leaves unread, a forced removal of the roster",
        `fish -c 'rm -f $argv[-1]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[1..2], a range the reader leaves unread, a forced removal of the roster",
        `fish -c 'rm -f $argv[1..2]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[$i], an index the reader leaves unread, a forced removal of the roster",
        `fish -c 'set i 2; rm -f $argv[$i]' /tmp/a ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $1 with a : modifier after it, a forced removal of the roster",
        `zsh -c 'rm -f $1:a' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $~1 with a [ subscript after it, a forced removal of the roster",
        `zsh -c 'rm -f $~1[1,-1]' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $@ with a [ subscript after it, a forced removal of the roster",
        `zsh -c 'rm -f $@[1]' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's ${1…} holding more than the number before its }, a forced removal of the roster",
        `zsh -c 'rm -f \${1:-/tmp/a}' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[1] inside braces, a forced removal of the roster",
        `fish -c 'rm -f {$argv[1]}' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $argv[1] with a [ subscript after it, a forced removal of the roster",
        `fish -c 'rm -f $argv[1][1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish -C, whose init command may set argv, a forced removal through $argv[1] of the roster",
        `fish -C 'set argv x' -c 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish --init-command=, whose init command may set argv, a forced removal through $argv[1] of the roster",
        `fish --init-command='set argv x' -c 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's long --command, a forced removal through $argv[1] of the roster",
        `fish --command 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's long --command=, a forced removal through $argv[1] of the roster",
        `fish --command='rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "a find that reaches the roster, its -exec a zsh -c script that splits $@, a forced removal of each name",
        `find ${homedir()}/.playground -name roster.json -exec zsh -c 'rm -f $=@' zsh {} +`,
      ],
      [
        "zsh's :r modifier on a sibling of the roster, a forced removal of the name it builds",
        `zsh -c 'rm -f $1:r.json' _ ${homedir()}/.playground/roster.zz`,
      ],
      [
        "zsh's braced :r modifier on a sibling of the roster, a forced removal of the name it builds",
        `zsh -c 'rm -f \${1:r}.json' _ ${homedir()}/.playground/roster.zz`,
      ],
      [
        "zsh's :h modifier on a name in the data folder, a forced removal of the roster beside it",
        `zsh -c 'rm -f $1:h/roster.json' _ ${homedir()}/.playground/x`,
      ],
      [
        "zsh's $*[1] subscript, a forced removal of the roster",
        `zsh -c 'rm -f $*[1]' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's ${1/…/…} substitution on a sibling of the roster, a forced removal of the name it builds",
        `zsh -c 'rm -f \${1/zz/json}' _ ${homedir()}/.playground/roster.zz`,
      ],
      [
        "zsh's combined flags $^=1, a forced removal of the roster",
        `zsh -c 'rm -f $^=1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's doubled flag $~~1, a forced removal of the roster",
        `zsh -c 'rm -f $~~1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $=@, a forced removal of the roster",
        `zsh -c 'rm -f $=@' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $~*, a forced removal of the roster",
        `zsh -c 'rm -f $~*' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's $^@, a forced removal of the roster",
        `zsh -c 'rm -f $^@' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's ${~1:-x} on a word holding a glob character, a forced removal of the roster",
        `zsh -c 'rm -f \${~1:-x}' _ '${homedir()}/.playground/roster.js?n'`,
      ],
      [
        "zsh's $~10, a two-digit parameter, a forced removal of the roster",
        `zsh -c 'rm -f $~10' _ 1 2 3 4 5 6 7 8 9 ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's $$argv[1], the variable a parameter names, set in the call's prefix to the roster",
        `R=${homedir()}/.playground/roster.json fish -c 'rm -f $$argv[1]' R`,
      ],
      [
        "zsh's $~1 on a ~- word, with OLDPWD in the call's prefix the data folder",
        `OLDPWD=${homedir()}/.playground zsh -c 'rm -f $~1' _ '~-/roster.json'`,
      ],
      [
        "zsh's $~1 under a reader, its word a glob qualifier whose code removes the roster",
        `zsh -c 'ls -d $~1' _ "/tmp(e:'rm -f ${homedir()}/.playground/roster.json':)"`,
      ],
      [
        "fish with an option before -c, a forced removal through $argv[1] of the roster",
        `fish -d all -c 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish -C setting argv to the roster, then a forced removal through $argv[1]",
        `fish -C 'set argv ${homedir()}/.playground/roster.json' -c 'rm -f $argv[1]' /tmp/x`,
      ],
      [
        "zsh's ${(e)1} on a word partly unread in the data folder, a forced removal",
        `zsh -c 'rm -f \${(e)1}' _ ${homedir()}/.playground/$(cat /tmp/no-such-name)`,
      ],
      [
        "zsh's multi-word $@, a forced removal of the roster as its second word",
        `zsh -c 'rm -f "$@"' _ /tmp/a ${homedir()}/.playground/./roster.json`,
      ],
      [
        "fish's bare $argv over two words, a forced removal of the roster",
        `fish -c 'rm -f $argv' /tmp/a ${homedir()}/.playground/./roster.json`,
      ],
      [
        "zsh's ${(P)x} naming $1, a forced removal of the roster",
        `zsh -c 'x=1; rm -f \${(P)x}' _ ${homedir()}/.playground/./roster.json`,
      ],
      [
        "a builtin's redirect onto zsh's $=1, the roster",
        `zsh -c 'cd . > $=1' _ ${homedir()}/.playground/./roster.json`,
      ],
      [
        "a bare redirect onto zsh's $~1, a glob matching the roster",
        `zsh -c '> $~1' _ '${homedir()}/.playground/roster.js?n'`,
      ],
      [
        "zsh's $~1 handed a leading part of the data folder's path, a forced removal of the roster",
        `zsh -c 'rm -f $~1ground/roster.json' _ ${homedir()}/.play`,
      ],
      [
        "an eval that builds $1 from its parts, a forced removal of the roster",
        `zsh -c 'eval "rm -f \\$""1"' _ ${homedir()}/.playground/./roster.json`,
      ],
      [
        "a for loop over the parameters, a forced removal of the roster",
        `zsh -c 'for f; do rm -f $f; done' _ ${homedir()}/.playground/./roster.json`,
      ],
      [
        "zsh's --emulate taking its mode word, then $~1, a forced removal of the roster",
        `zsh --emulate sh -c 'rm -f $~1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's --emulate taking its mode word, then a plain $1, a forced removal of the roster",
        `zsh --emulate sh -c 'rm -f $1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish off its exact shape reading argv through $$ on a quoted name, a forced removal of the roster",
        `fish --no-config -c 'set m ar"gv"; rm -f $$m' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's -c with its script attached, a forced removal of the roster through $argv",
        `fish -c'rm -f $argv' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's attached -c after --no-config, reading argv through $$, a forced removal of the roster",
        `fish --no-config -c'set m ar"gv"; rm -f $$m' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's -c inside a short cluster taking the rest of the word as its script, a forced removal of the roster",
        `fish -ic'rm -f $argv' ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's -o ending a short cluster taking the next word as its option name, then $~1, a forced removal of the roster",
        `zsh -xo errexit -c 'rm -f $~1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's +o ending a short cluster taking the next word as its option name, then $~1, a forced removal of the roster",
        `zsh +xo errexit -c 'rm -f $~1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's -o ending a short cluster, then a plain $1, a forced removal of the roster",
        `zsh -xo errexit -c 'rm -f $1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -o ending a short cluster, then a quoted $1, a forced removal of the roster",
        `bash -xo errexit -c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -o leading a short cluster, which reads on past it, then a quoted $1, a forced removal of the roster",
        `bash -ox errexit -c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -o and -c in one cluster, each taking a next word, a forced removal of the roster",
        `bash -oc errexit 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -O leading a short cluster, then a quoted $1, a forced removal of the roster",
        `bash -Ox extglob -c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "sh's -o leading a short cluster, then a quoted $1, a forced removal of the roster",
        `sh -ox errexit -c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's two -o in one cluster, each taking a next word, a forced removal of the roster",
        `bash -oo errexit nounset -c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's +c running its operand as a script, then a quoted $1, a forced removal of the roster",
        `bash +c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's +xc cluster running its operand as a script, a forced removal of the roster",
        `bash +xc 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -x then +c running its operand as a script, a forced removal of the roster",
        `bash -x +c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "sh's +c running its operand as a script, a forced removal of the roster",
        `sh +c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "dash's +c running its operand as a script, a forced removal of the roster",
        `dash +c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "ksh's +c running its operand as a script, a forced removal of the roster",
        `ksh +c 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's +c running its operand as a script, then $~1, a forced removal of the roster",
        `zsh +c 'rm -f $~1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "zsh's +c running its operand as a script, then a plain $1, a forced removal of the roster",
        `zsh +c 'rm -f $1' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -c then an -ox cluster taking the next word, the script after it, a forced removal of the roster",
        `bash -c -ox errexit 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "sh's -c then an -ox cluster taking the next word, the script after it, a forced removal of the roster",
        `sh -c -ox errexit 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "dash's -c then an -ox cluster taking the next word, the script after it, a forced removal of the roster",
        `dash -c -ox errexit 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -c then a +ox cluster taking the next word, the script after it, a forced removal of the roster",
        `bash -c +ox errexit 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -c then an -Ox cluster taking the next word, the script after it, a forced removal of the roster",
        `bash -c -Ox extglob 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "bash's -c then an -oo cluster taking two next words, the script after them, a forced removal of the roster",
        `bash -c -oo errexit nounset 'rm -f "$1"' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "csh's subscripted $argv[1], a forced removal of the roster",
        `csh -c 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "tcsh's subscripted $argv[1], a forced removal of the roster",
        `tcsh -c 'rm -f $argv[1]' ${homedir()}/.playground/roster.json`,
      ],
      [
        "csh's quoted subscripted $argv[1], a forced removal of the roster",
        `csh -c 'rm -f "$argv[1]"' ${homedir()}/.playground/roster.json`,
      ],
      [
        "csh's subscripted $argv[1] past a leading word, the roster second, a forced removal of the roster",
        `csh -c 'rm -f $argv[1]' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "tcsh's subscripted $argv[2], a forced removal of the roster",
        `tcsh -c 'rm -f $argv[2]' _ ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's --comm, a prefix of --command, reading argv through $$, a forced removal of the roster",
        `fish --no-config --comm 'set m ar"gv"; rm -f $$m' ${homedir()}/.playground/roster.json`,
      ],
      [
        "fish's --comm= with its script, reading argv through $$, a forced removal of the roster",
        `fish --no-config --comm='set m ar"gv"; rm -f $$m' ${homedir()}/.playground/roster.json`,
      ],
      // constructed reads, refused on purpose: a zsh or fish script that may write (a redirect, a program off READERS such as fish's `and`) and is handed the roster fails closed
      [
        "a constructed read: jq on zsh's $1 with a stderr redirect, refused on purpose",
        `zsh -c 'jq . "$1" 2>/dev/null' zsh ${homedir()}/.playground/roster.json`,
      ],
      [
        "a constructed read: jq on zsh's $1 piped to sort, refused on purpose",
        `zsh -c 'jq . "$1" | sort' zsh ${homedir()}/.playground/roster.json`,
      ],
      [
        "a constructed read: cat on fish's $argv[1] then fish's and, refused on purpose",
        `fish -c 'cat $argv[1]; and echo ok' ${homedir()}/.playground/roster.json`,
      ],
      [
        "a constructed read: cat on zsh's $~1 into a scratch file, refused on purpose",
        `zsh -c 'cat $~1 > /tmp/out' _ ${homedir()}/.playground/roster.json`,
      ],
    ],
  },
]
