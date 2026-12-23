import type { Group } from "./_shared"

// A printed environment on a line that names an archive program and that the shared reader throws on, past its 256 scripts; rows are data, as refused-forms.ts says.
const UNREAD = `${"eval ".repeat(300)}ls`
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-env-dump"],
    rows: () => [
      ["env before a listing", `env; tar -tf a.tgz; ${UNREAD}`],
      ["printenv before a mention of tar", `printenv; echo tar; ${UNREAD}`],
      ["export before a mention of unzip", `export; echo unzip; ${UNREAD}`],
    ],
  },
]
