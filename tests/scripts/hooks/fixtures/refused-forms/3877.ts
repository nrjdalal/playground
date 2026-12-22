import { type Group } from "./_shared"

// #3877: a glob whose bracket class may spell a guarded file's name, and a guarded name followed only by parts the hook cannot read; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["process tmp"],
    guards: ["no-roster-write"],
    rows: () => [
      [
        "a class for the roster's first letter under tee",
        "tee ~/.playground/[[:lower:]]oster.json",
      ],
      [
        "a class for the roster's last letter after a redirect",
        "echo x > ~/.playground/roster.jso[[:alpha:]]",
      ],
      ["a class as cp's destination", "cp a ~/.playground/[[:alnum:]]oster.json"],
      ["a class inside the roster's extension", "tee ~/.playground/roster.[[:lower:]]son"],
      ["a class in the data folder's name", "tee ~/.play[[:lower:]]round/roster.json"],
      ["a negated class that leaves the letter in", "tee ~/.playground/[![:digit:]]oster.json"],
      [
        "a class for the roster's dot as mv's destination",
        "mv a ~/.playground/roster[[:punct:]]json",
      ],
      [
        "a class in the approvals log's name",
        "tee ~/.playground/ops/tick/[[:lower:]]nused-approvals.jsonl",
      ],
      ["a negated class with !", "tee ~/.playground/[![:punct:]]oster.json"],
      ["a negated class with ^", "tee ~/.playground/[^[:punct:]]oster.json"],
      ["a negated control class", "tee ~/.playground/[![:cntrl:]]oster.json"],
      ["a negated class name the shell does not know", "tee ~/.playground/[![:foo:]]oster.json"],
      ["a negated collating symbol", "tee ~/.playground/[![.space.]]oster.json"],
      ["a negated class for the last letter", "tee ~/.playground/roster.jso[![:punct:]]"],
      ["a negated class in the data folder's name", "tee ~/.play[![:punct:]]round/roster.json"],
      ["a negated class name in mixed case", "tee ~/.playground/[![:Lower:]]oster.json"],
      ["a negated class name in upper case", "tee ~/.playground/[![:LOWER:]]oster.json"],
      ["a negated upper-case letter with !", "tee ~/.playground/[!R]oster.json"],
      ["a negated upper-case letter with ^", "tee ~/.playground/[^R]oster.json"],
      ["a class after an unread folder", 'tee "$UNSET"/[[:lower:]]oster.json'],
      ["a class for the last letter after an unread folder", 'tee "$UNSET"/roster.jso[[:alpha:]]'],
      ["a negated class after an unread folder", 'tee "$UNSET"/[![:punct:]]oster.json'],
      ["a negated mixed-case class after an unread folder", 'tee "$UNSET"/[![:Lower:]]oster.json'],
      ["a negated upper-case letter after an unread folder", 'tee "$UNSET"/[!R]oster.json'],
      ["the roster's name and an unread tail under tee", 'tee "$UNSET"/roster.json"$EMPTY"'],
      [
        "the roster's name and an unread tail after a redirect",
        'echo x > "$UNSET/roster.json$EMPTY"',
      ],
      ["a braced unread tail after an append", 'echo x >> "$UNSET/roster.json${EMPTY}"'],
      ["two unread parts as the tail", 'echo x > "$UNSET/roster.json$A$B"'],
      ["a substitution as the tail of cp's destination", 'cp a "$UNSET/roster.json$(true)"'],
      ["an unread tail as sort's output", 'sort -o "$UNSET/roster.json$EMPTY" a'],
      [
        "the approvals log's name and an unread tail",
        'tee "$UNSET/ops/tick/unused-approvals.jsonl$EMPTY"',
      ],
    ],
  },
]
