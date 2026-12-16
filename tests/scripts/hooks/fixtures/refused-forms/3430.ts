import type { Group } from "./_shared"

// #3430: GitHub's REST reference renames a branch at branches/<branch>/rename, changes its protection under branches/<branch>/protection, and writes the rulesets that can guard main and canary under rulesets, so each such write to this repository (acme-labs/demo here) undoes canary's guard. Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a rename of canary",
        "gh api -X POST repos/acme-labs/demo/branches/canary/rename -f new_name=x",
      ],
      [
        "a protection delete of canary",
        "gh api -X DELETE repos/acme-labs/demo/branches/canary/protection",
      ],
      [
        "a protection update of main",
        "gh api -X PUT repos/acme-labs/demo/branches/main/protection -F enforce_admins=false",
      ],
      [
        "an admin enforcement delete",
        "gh api -X DELETE repos/acme-labs/demo/branches/canary/protection/enforce_admins",
      ],
      [
        "a review rule update",
        "gh api -X PATCH repos/acme-labs/demo/branches/canary/protection/required_pull_request_reviews -F required_approving_review_count=0",
      ],
      [
        "a signature rule delete",
        "gh api -X DELETE repos/acme-labs/demo/branches/canary/protection/required_signatures",
      ],
      [
        "a status check delete",
        "gh api -X DELETE repos/acme-labs/demo/branches/canary/protection/required_status_checks",
      ],
      [
        "a status context set",
        "gh api -X PUT repos/acme-labs/demo/branches/canary/protection/required_status_checks/contexts -f 'contexts[]=x'",
      ],
      [
        "a push restriction delete",
        "gh api -X DELETE repos/acme-labs/demo/branches/main/protection/restrictions",
      ],
      [
        "a user restriction add",
        "gh api -X POST repos/acme-labs/demo/branches/canary/protection/restrictions/users -f 'users[]=x'",
      ],
      ["a ruleset create", "gh api -X POST repos/acme-labs/demo/rulesets -f name=x"],
      ["a ruleset update", "gh api -X PUT repos/acme-labs/demo/rulesets/5 -f enforcement=disabled"],
      ["a ruleset delete", "gh api -X DELETE repos/acme-labs/demo/rulesets/5"],
    ],
  },
  {
    folders: ["checkout on canary"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a protection delete by {branch}",
        "gh api -X DELETE repos/{owner}/{repo}/branches/{branch}/protection",
      ],
      ["a rename by :branch", "gh api repos/:owner/:repo/branches/:branch/rename -f new_name=x"],
    ],
  },
]
