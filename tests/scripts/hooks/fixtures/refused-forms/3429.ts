import type { Group } from "./_shared"

// #3429: gh fills {owner}, {repo} and {branch}, and the older :owner, :repo and :branch, in a gh api endpoint and a -F field from the folder it runs in, {branch} with its checked-out branch, so each ref write spelled with one from a checkout of this repository (acme-labs/demo here) on canary moves canary. Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout on canary"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a ref update by {branch}",
        "gh api -X PATCH repos/acme-labs/demo/git/refs/heads/{branch} -f sha=x -F force=true",
      ],
      [
        "a ref update by :branch",
        "gh api -X PATCH repos/acme-labs/demo/git/refs/heads/:branch -f sha=x",
      ],
      [
        "a ref delete by {owner}/{repo} and {branch}",
        "gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/{branch}",
      ],
      [
        "a ref delete by :owner/:repo and :branch",
        "gh api -X DELETE repos/:owner/:repo/git/refs/heads/:branch",
      ],
      [
        "a ref update of canary by :owner/:repo",
        "gh api -X PATCH repos/:owner/:repo/git/refs/heads/canary -f sha=x",
      ],
      [
        "a ref create by a {branch} field",
        "gh api repos/acme-labs/demo/git/refs -F ref=refs/heads/{branch} -f sha=x",
      ],
      [
        "a merge into a :branch field",
        "gh api repos/acme-labs/demo/merges -F base=:branch -f head=w",
      ],
      [
        "a file write to a {branch} field",
        "gh api -X PUT repos/acme-labs/demo/contents/x -f message=m -f content=Zg== -F branch={branch}",
      ],
    ],
  },
  // a -f field gh sends as typed, holding an owner or repo placeholder, beside a protected write that names this repository, from a folder with no remote to fill the placeholder from
  {
    folders: ["checkout", "home"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a ref update of canary beside an :owner field",
        "gh api -X PATCH repos/acme-labs/demo/git/refs/heads/canary -f sha=x -f note=:owner",
      ],
      [
        "a ref update of canary beside a {repo} field",
        "gh api -X PATCH repos/acme-labs/demo/git/refs/heads/canary -f sha=x -f note={repo}",
      ],
      [
        "a file write to the default branch beside an {owner} field",
        "gh api -X PUT repos/acme-labs/demo/contents/x -f message=m -f content=Zg== -f note={owner}",
      ],
    ],
  },
]
