import type { Group } from "./_shared"

// #4363: a curl write to GitHub's API whose host is written with an empty port, or with a pattern curl expands right after it, is the same write as the plain one, so it is refused (acme-labs/demo is this repository here). Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a curl file write with a brace right after the host",
        'curl -X PUT "https://api.github.com{/repos/acme-labs/other/contents/x}" -d @b.json',
      ],
      [
        "a curl file write with a range right after the host",
        'curl -X PUT "https://api.github.com[/-/]repos/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write with a range in the port",
        'curl -X PUT "https://api.github.com:44[3-3]/repos/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write at an empty port",
        "curl -X PUT https://api.github.com:/repos/acme-labs/other/contents/x -d @b.json",
      ],
    ],
  },
]
