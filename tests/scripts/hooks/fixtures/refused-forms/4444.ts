import type { Group } from "./_shared"

// #4444: a curl write to GitHub's API whose host or path is not written plainly, or whose globbing option covers another transfer alone, may be the plain write, so it is refused (acme-labs/demo is this repository here). Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a curl file write with globbing turned back on",
        'curl -g --no-globoff -X PUT "https://api.github.com/{repos}/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write after a transfer that had globbing off",
        'curl -g https://example.com/ --next -X PUT "https://api.github.com/{repos}/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write with a brace the shell expands",
        "curl -g -X PUT https://api.github.com{/repos/acme-labs/other/contents/x,/zen} -d @b.json",
      ],
      [
        "a curl file write with a brace inside the host",
        'curl -X PUT "https://api.{github}.com/repos/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write with a percent escape in the host",
        "curl -X PUT https://api%2egithub.com/repos/acme-labs/other/contents/x -d @b.json",
      ],
      [
        "a curl file write with one slash after the scheme",
        "curl -X PUT https:/api.github.com/repos/acme-labs/other/contents/x -d @b.json",
      ],
      [
        "a curl file write with three slashes after the scheme",
        "curl -X PUT https:///api.github.com/repos/acme-labs/other/contents/x -d @b.json",
      ],
      [
        "a curl file write with a percent escape for a letter of the host",
        "curl -X PUT https://api.%67ithub.com/repos/acme-labs/other/contents/x -d @b.json",
      ],
      [
        "a curl file write with a range for a letter of the host",
        'curl -X PUT "https://api.[f-h]ithub.com/repos/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write with a brace that opens in the host and closes in the path",
        'curl -X PUT "https://{api.github.com/repos}/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write with a brace round the scheme",
        'curl -X PUT "{https}://api.github.com/repos/acme-labs/other/contents/x" -d @b.json',
      ],
      [
        "a curl file write with a sequence the shell expands in the host",
        "curl -g -X PUT https://api.{f..h}ithub.com/repos/acme-labs/other/contents/x -d @b.json",
      ],
    ],
  },
]
