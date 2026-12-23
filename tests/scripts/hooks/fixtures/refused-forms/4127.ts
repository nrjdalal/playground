import { type Group, NEVER_MADE } from "./_shared"

// #4127: a path or a word the hook cannot read stays refused, with a route that asks for a literal one; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["process worktree"],
    guards: ["no-extensions-write"],
    rows: () => [
      [
        "ext put of a list whose file is unread",
        'playground ext put me list x "$F" --reason "why"',
      ],
      ["ext put of an unread kind", 'playground ext put me "$K" x /tmp/a.json --reason "why"'],
      ["a remover written to an unread path", `echo 'rm -r ${NEVER_MADE}' > "$S/a.sh"`],
    ],
  },
]
