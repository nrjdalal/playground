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
    ],
  },
]
