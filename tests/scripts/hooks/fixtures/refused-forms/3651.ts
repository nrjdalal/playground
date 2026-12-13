import type { Group } from "./_shared"

// #3651: addDiscussionComment joins MUTATIONS, so a mutation beside it, an alias of its name over another mutation, and its sibling mutations stay refused. Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a discussion's comment beside a protection rule delete",
        `gh api graphql -f query='mutation { addDiscussionComment(input: {discussionId: "x", body: "ok"}) { clientMutationId } deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a merge under the alias addDiscussionComment",
        `gh api graphql -f query='mutation { addDiscussionComment: mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a discussion's comment update",
        `gh api graphql -f query='mutation { updateDiscussionComment(input: {commentId: "x", body: "ok"}) { clientMutationId } }'`,
      ],
      [
        "a discussion's comment delete",
        `gh api graphql -f query='mutation { deleteDiscussionComment(input: {id: "x"}) { clientMutationId } }'`,
      ],
    ],
  },
]
