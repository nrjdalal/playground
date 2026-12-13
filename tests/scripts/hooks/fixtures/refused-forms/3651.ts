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
      [
        "a discussion's comment with a capital A",
        `gh api graphql -f query='mutation { AddDiscussionComment(input: {discussionId: "x", body: "ok"}) { clientMutationId } }'`,
      ],
      [
        "a discussion's create",
        `gh api graphql -f query='mutation { createDiscussion(input: {repositoryId: "x", title: "t", body: "b", categoryId: "c"}) { clientMutationId } }'`,
      ],
      [
        "a discussion's comment marked as the answer",
        `gh api graphql -f query='mutation { markDiscussionCommentAsAnswer(input: {id: "x"}) { clientMutationId } }'`,
      ],
      [
        "a second operation that merges, picked by operationName",
        `gh api graphql -f query='mutation A { addDiscussionComment(input: {discussionId: "x", body: "ok"}) { clientMutationId } } mutation B { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }' -f operationName=B`,
      ],
    ],
  },
]
