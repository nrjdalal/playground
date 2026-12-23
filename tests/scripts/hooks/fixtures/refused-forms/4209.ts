import type { Group } from "./_shared"

// #4209: a playground call takes words its own text does not hold from an alias the line sets or from GNU parallel's input, so each row is judged with them; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["process worktree", "process home"],
    guards: ["no-extensions-write"],
    rows: () => [
      [
        "a proposed reset through an alias, given a reason after it",
        "alias p='playground settings reset wa.replyPolicy --propose'; p --reason x",
      ],
      [
        "a proposed reset under parallel, given a reason by its input",
        "echo '--reason x' | parallel playground settings reset wa.replyPolicy --propose",
      ],
      [
        "a proposed set through an alias, given a reason after it",
        "alias p='playground settings set wa.replyPolicy x --propose'; p --reason x",
      ],
      [
        "a proposed set under parallel, given a reason by its input",
        "echo '--reason x' | parallel playground settings set wa.replyPolicy x --propose",
      ],
      [
        "a reset through an alias of the CLI's name",
        "alias p=playground; p settings reset wa.replyPolicy --reason x",
      ],
      [
        "a reset whose every word parallel's input gives",
        "echo 'settings reset wa.replyPolicy --reason x' | parallel playground",
      ],
      ["ext add through an alias of the CLI's name", "alias p=playground; p ext add acme /tmp/a"],
      [
        "ext add through an alias set on the line before",
        "alias p=playground\np ext add acme /tmp/a",
      ],
      [
        "ext add through the second alias one command sets",
        "alias a=ls p=playground; p ext add acme /tmp/a",
      ],
      ["ext add through an alias of an alias", "alias p=playground q=p; q ext add acme /tmp/a"],
      [
        "a reset through an alias ending in a blank, which opens the next word to an alias",
        "alias p='playground ' s='settings reset wa.replyPolicy'; p s --reason x",
      ],
      [
        "ext add through an alias behind an assignment",
        "alias p=playground; A=1 p ext add acme /tmp/a",
      ],
      ["ext add through an alias in a group", "alias p=playground; { p ext add acme /tmp/a; }"],
      ["ext add through an alias in a subshell", "alias p=playground; (p ext add acme /tmp/a)"],
      [
        "ext add through an alias in a substitution",
        "alias p=playground; echo $(p ext add acme /tmp/a)",
      ],
      [
        "ext add through an alias in a bash -c script",
        "bash -c $'shopt -s expand_aliases\\nalias p=playground\\np ext add acme /tmp/a'",
      ],
      [
        "ext add through an alias of a runner's call",
        "alias p='bunx playground'; p ext add acme /tmp/a",
      ],
      [
        "ext add through an alias whose text runs a command first",
        "alias p='cd /tmp; playground'; p ext add acme /tmp/a",
      ],
      [
        "ext put under env_parallel, its last words from its input",
        "echo x | env_parallel playground ext put me doc x",
      ],
      [
        "ext add whose command word parallel's input replaces",
        "echo ext | parallel playground {} add acme /tmp/a",
      ],
      [
        "ext add under parallel by the CLI's file, its words from its input",
        "echo 'ext add a b' | parallel bun packages/scripts/src/playground/cli.ts",
      ],
      [
        "ext add whose verb parallel takes from its input on the line",
        "parallel playground ext ::: add ::: acme",
      ],
      [
        "ext add whose verb parallel takes from a file of words",
        "parallel playground ext :::: /tmp/words",
      ],
      [
        "ext add whose program parallel takes from its input",
        "parallel {} ext add acme /tmp/a ::: playground",
      ],
      [
        "uninstall under parallel, its option from its input",
        "parallel playground uninstall ::: --purge",
      ],
      [
        "ext add under parallel given a placeholder of its own",
        "echo ext | parallel -I ,, playground ,, add acme /tmp/a",
      ],
      [
        "ext add under parallel given a mark of its own for its input",
        "parallel --arg-sep ,, playground ext ,, add",
      ],
      [
        "ext add under parallel whose placeholder a variable sets",
        "PARALLEL='-I ,,' parallel playground ,, add acme /tmp/a ::: ext",
      ],
      [
        "ext add whose verb parallel splits out of a quoted word",
        "parallel playground 'ext add' ::: acme",
      ],
      [
        "ext add through an alias a later command that never runs sets again",
        "alias p=playground; false && alias p=ls; p ext add acme /tmp/a",
      ],
      [
        "ext add through an alias a subshell sets again",
        "alias p=playground; (alias p=ls); p ext add acme /tmp/a",
      ],
      [
        "ext add through an alias of an alias whose name is an argument too",
        "alias a='p ext' p=playground; a add p /tmp/a",
      ],
      [
        "ext add through an alias an alias's text sets",
        "alias d='alias p=playground'; d; p ext add acme /tmp/a",
      ],
      [
        "ext add through an alias after one whose text ends in an operator",
        "alias t='true;' p=playground; t p ext add acme /tmp/a",
      ],
      [
        "ext add through an alias after one whose text opens a body",
        "alias t='if true; then' p=playground; t p ext add acme /tmp/a; fi",
      ],
      [
        "ext add through an alias after an empty one",
        "alias e='' p=playground; e p ext add acme /tmp/a",
      ],
      [
        "ext add whose verb a -g alias that never runs would hide",
        "alias p=playground; false && alias -g add=x; p ext add acme /tmp/a",
      ],
      [
        "ext add whose command word an alias that never runs would hide",
        "alias p='playground '; false && alias ext=x; p ext add acme /tmp/a",
      ],
      [
        "ext add through an alias after one whose text ends a case pattern",
        "alias t='case a in a)' p=playground; t p ext add acme /tmp/a;; esac",
      ],
      [
        "ext add under parallel after an option's word the hook cannot read",
        "parallel -j $X playground ,, add acme /tmp/a ::: ext",
      ],
      [
        "ext add whose program parallel's input completes",
        "parallel play{} ext add acme /tmp/a ::: ground",
      ],
      [
        "ext add whose verb a numbered placeholder takes",
        "parallel playground ext {1} acme /tmp/a ::: add",
      ],
      [
        "ext add as parallel's second command, after a reader",
        "parallel grep x a ';' playground ext {} acme /tmp/a ::: add",
      ],
      [
        "ext add in a quoted call, under an option the hook does not know",
        "PARALLEL='-N3' parallel 'playground ext' ::: add acme /tmp/a",
      ],
      [
        "ext add in a quoted call whose input is cut into words",
        "parallel --colsep ' ' 'playground ext' ::: 'add acme /tmp/a'",
      ],
      [
        "ext add in a shell's script in a quoted call",
        "parallel \"bash -c 'playground ext {} acme /tmp/a'\" ::: add",
      ],
      [
        "ext add in a shell's script given as a word",
        "parallel 'sh -c \"playground ext {} acme /tmp/a\"' ::: add",
      ],
      [
        "ext add behind an eval under parallel, its verb from its input",
        "parallel eval playground ext ::: 'add acme /tmp/a'",
      ],
      [
        "ext add as a quoted call's second command, with no blank before it",
        "parallel 'true;playground ext {} acme /tmp/a' ::: add",
      ],
      [
        "ext add whose whole input a word splitter cuts, under a call typed as words",
        "parallel --colsep ' ' playground ext ::: 'add acme /tmp/a'",
      ],
      [
        "ext add behind xargs in a quoted call",
        "parallel 'echo {} | xargs playground' ::: 'ext add acme /tmp/a'",
      ],
      ["uninstall with a word the hook cannot read", "playground uninstall $X"],
      [
        "uninstall through an alias whose last word is one a shell keeps, ahead of its option",
        "alias p='playground uninstall time'; p --purge",
      ],
    ],
  },
]
