import type { Group } from "./_shared"

// A GLM session's database client in a call the shared reader throws on, past its 256 scripts; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["glm repo"],
    guards: ["no-glm-heavy-path"],
    rows: () => [
      ["a client before a line the reader throws on", `psql app; ${"eval ".repeat(300)}ls`],
      ["a client on the line after it", `${"eval ".repeat(300)}ls\npg_dump app`],
    ],
  },
]
