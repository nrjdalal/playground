import type { Group } from "./_shared"

// #4012: a curl write to GitHub's API whose URL puts a run-time part right after the host, or names the repository by its id, may reach the contents or git-data API of a repository other than this one (acme-labs/demo here), so it is refused. Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a curl write whose path is a run-time part right after the host",
        'curl -X PUT "https://api.github.com$P" -d @b.json',
      ],
      [
        "a curl write whose path is a braced run-time part right after the host",
        'curl -X PUT "https://api.github.com${P}" -d @b.json',
      ],
      [
        "a curl file write with a run-time port",
        'curl -X PUT "https://api.github.com:$PORT/repos/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write to a repository named by its id",
        "curl -X PUT https://api.github.com/repositories/123/contents/x -d @b.json",
      ],
    ],
  },
]
