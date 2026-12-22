import type { Group } from "./_shared"

// #4208: a settings reset passes with --propose as its one option, beside the key alone, since ops-wa then asks the owner and resets on their yes, and a CLI from before that form stops at its missing --reason; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout", "data folder", "home"],
    guards: ["no-extensions-write"],
    rows: ({ CLI_DIR }) => [
      [
        "a guard key's reset with the propose flag and a reason",
        "playground settings reset wa.replyPolicy --propose --reason x",
      ],
      [
        "a guard key's reset with a reason, then the propose flag",
        "playground settings reset wa.replyPolicy --reason x --propose",
      ],
      [
        "a guard key's reset with the propose flag and a scope",
        "playground settings reset wa.replyPolicy --propose --scope acme",
      ],
      [
        "a guard key's reset with the propose flag and a by",
        "playground settings reset wa.replyPolicy --propose --by owner",
      ],
      [
        "a guard key's reset with the propose flag and the owner's message flag",
        "playground settings reset wa.replyPolicy --propose --from-owner-msg own1",
      ],
      [
        "a guard key's reset with the propose flag and a dry run",
        "playground settings reset wa.replyPolicy --propose --dry-run",
      ],
      [
        "a guard key's reset with the propose flag twice",
        "playground settings reset wa.replyPolicy --propose --propose",
      ],
      [
        "a guard key's reset with the propose flag given a value",
        "playground settings reset wa.replyPolicy --propose=1",
      ],
      [
        "a guard key's reset with the propose flag and a second word",
        "playground settings reset wa.replyPolicy x --propose",
      ],
      [
        "a guard key's reset with the propose flag as the reason",
        "playground settings reset wa.replyPolicy --reason --propose",
      ],
      [
        "a guard key's reset with the propose flag inside a quoted word",
        'playground settings reset wa.replyPolicy "--propose --reason x"',
      ],
      [
        "a guard key's proposed reset with a word the hook cannot read",
        'playground settings reset wa.replyPolicy --propose "$MORE"',
      ],
      [
        "a proposed reset of a key the hook cannot read",
        'playground settings reset "$KEY" --propose',
      ],
      [
        "a job's reset with the propose flag and a reason",
        "playground settings reset jobs.opsFlow --propose --reason x",
      ],
      [
        "a guard key's reset with the propose flag and a reason through a checkout's cli.ts",
        `bun ${CLI_DIR}/cli.ts settings reset wa.replyPolicy --propose --reason x`,
      ],
      [
        "a guard key's reset chained after a proposed one",
        "playground settings reset wa.replyPolicy --propose && playground settings reset wa.owner --reason x",
      ],
    ],
  },
]
