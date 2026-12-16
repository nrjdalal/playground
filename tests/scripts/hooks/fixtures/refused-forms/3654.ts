import type { Group } from "./_shared"

// #3654: echo and printf's %b keep the escaped quotes only $'...' decodes, so --input's JSON reads to the hook as the shell prints it, and a printf format holding one, which zsh and bash print apart, stays unread. Rows are data, as refused-forms.ts says.
const BODY = String.raw`{"query": "mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: $id}) { clientMutationId } }", "note": "a\", \"query\": \"query { viewer { login } }"}`
const MERGE = String.raw`{"query": "mutation { mergePullRequest(input: {pullRequestId: $id}) { clientMutationId } }", "note": "a\", \"query\": \"query { viewer { login } }"}`

export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      ["an escaped-quote body from echo", `echo '${BODY}' | gh api graphql --input -`],
      ["an escaped-quote body from echo -e", `echo -e '${BODY}' | gh api graphql --input -`],
      [
        "an escaped-quote body as printf's %b argument",
        `printf '%b' '${BODY}' | gh api graphql --input -`,
      ],
      ["an escaped-quote body as printf's format", `printf '${BODY}' | gh api graphql --input -`],
      [
        "an escaped-quote body from echo with a merge",
        `echo '${MERGE}' | gh api graphql --input -`,
      ],
    ],
  },
]
