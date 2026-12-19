import type { Group } from "./_shared"

// #3958: GitHub makes a commit written through its API under the token account's email and signs it with no key of the owner's, so a GitHub tool's file write, a git-data write (a blob, a tree, a commit, a ref made or moved) and a curl write to the contents or git-data API of any repository but this one (acme-labs/demo here) are refused, each with a repository the hook cannot read counted as another. Rows are data, as refused-forms.ts says.
const other = { owner: "acme-labs", repo: "other" }
const API = "https://api.github.com/repos/acme-labs/other"
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a GitHub tool's file write to another repository's work branch",
        {
          input: { ...other, branch: "work", content: "x", message: "m", path: "x" },
          tool: "mcp__github-shared__create_or_update_file",
        },
      ],
      [
        "a GitHub tool's file write to another repository's default branch",
        {
          input: { ...other, content: "x", message: "m", path: "x" },
          tool: "mcp__github__create_or_update_file",
        },
      ],
      [
        "a GitHub tool's file delete on another repository",
        {
          input: { ...other, branch: "work", message: "m", path: "x", sha: "abc" },
          tool: "mcp__github-shared__delete_file",
        },
      ],
      [
        "a GitHub tool's files pushed to another repository",
        {
          input: { ...other, branch: "work", files: [], message: "m" },
          tool: "mcp__github-shared__push_files",
        },
      ],
      [
        "a GitHub tool's file write to another owner's repository",
        {
          input: {
            branch: "main",
            content: "x",
            message: "m",
            owner: "someone",
            path: "x",
            repo: "notes",
          },
          tool: "mcp__github-shared__create_or_update_file",
        },
      ],
      [
        "a GitHub tool's file write whose owner is no string",
        {
          input: { branch: "work", content: "x", message: "m", owner: 5, path: "x", repo: "other" },
          tool: "mcp__github-shared__create_or_update_file",
        },
      ],
      ["a blob made", "gh api -X POST repos/acme-labs/other/git/blobs -f content=x"],
      ["a tree made", "gh api -X POST repos/acme-labs/other/git/trees -f base_tree=t"],
      ["a commit made", "gh api -X POST repos/acme-labs/other/git/commits -f message=m -f tree=t"],
      [
        "a commit made by an implied method",
        "gh api repos/acme-labs/other/git/commits -f message=m -f tree=t",
      ],
      [
        "a commit made by --method",
        "gh api --method POST repos/acme-labs/other/git/commits -f message=m",
      ],
      ["a ref made", "gh api repos/acme-labs/other/git/refs -f ref=refs/heads/x -f sha=s"],
      [
        "a ref moved",
        "gh api -X PATCH repos/acme-labs/other/git/refs/heads/main -f sha=s -F force=true",
      ],
      ["a ref moved by PUT", "gh api -X PUT repos/acme-labs/other/git/refs/heads/x -f sha=s"],
      [
        "a ref moved by a method the hook cannot read",
        'gh api -X "$M" repos/acme-labs/other/git/refs/heads/x -f sha=s',
      ],
      ["a commit made by its full URL", `gh api -X POST ${API}/git/commits -f message=m`],
      [
        "a commit made in another letter case",
        "gh api -X POST repos/acme-labs/other/Git/Commits -f message=m",
      ],
      [
        "a commit made through a dot segment",
        "gh api -X POST repos/acme-labs/other/issues/../git/commits -f message=m",
      ],
      ["a curl file write", `curl -X PUT ${API}/contents/x -d '{"message":"m","content":"eA=="}'`],
      ["a curl file write by --request", `curl --request PUT ${API}/contents/x -d @body.json`],
      ["a curl file write by -X joined", `curl -XPUT ${API}/contents/x -d @body.json`],
      ["a curl file write by --url", `curl -X PUT --url ${API}/contents/x -d @body.json`],
      ["a curl file write by an upload", `curl -T body.json ${API}/contents/x`],
      ["a curl file write by data alone", `curl ${API}/contents/x -d @body.json`],
      ["a curl file write by --json", `curl --json @body.json ${API}/contents/x`],
      [
        "a curl file write with no scheme",
        "curl -X PUT api.github.com/repos/acme-labs/other/contents/x -d @body.json",
      ],
      [
        "a curl file write with a header",
        `curl -H 'Accept: application/vnd.github+json' -X PUT ${API}/contents/x -d @b.json`,
      ],
      ["a curl file delete", `curl -X DELETE ${API}/contents/x -d '{"message":"m","sha":"abc"}'`],
      ["a curl file write in another letter case", `curl -X PUT ${API}/Contents/x -d @body.json`],
      [
        "a curl file write through a dot segment",
        `curl -X PUT ${API}/issues/../contents/x -d @body.json`,
      ],
      [
        "a curl file write through a percent escape",
        `curl -X PUT ${API}/%63ontents/x -d @body.json`,
      ],
      [
        "a curl file write by a method the hook cannot read",
        `curl -X "$M" ${API}/contents/x -d @body.json`,
      ],
      [
        "a curl file write to a repository built at run time",
        'curl -X PUT "https://api.github.com/repos/$R/contents/x" -d @body.json',
      ],
      ["a curl write to a path built at run time", `curl -X PUT "${API}/$P" -d @body.json`],
      ["a curl commit made", `curl -X POST ${API}/git/commits -d @commit.json`],
      ["a curl blob made", `curl ${API}/git/blobs -d '{"content":"x"}'`],
      ["a curl ref moved", `curl -X PATCH ${API}/git/refs/heads/main -d '{"sha":"s"}'`],
    ],
  },
]
