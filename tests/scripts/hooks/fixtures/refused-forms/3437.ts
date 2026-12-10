import type { Group } from "./_shared"

// #3437 and #3438: a gh api write to this repository (acme-labs/demo here) passes only when its method and path are on the hook's list, judged as GitHub routes the path, past its dot segments; a GraphQL mutation passes only when the list names it, on any repository, since a node id names none. Rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-protected-push"],
    rows: () => [
      [
        "a protection delete past a step back",
        "gh api -X DELETE repos/acme-labs/demo/branches/x/../canary/protection",
      ],
      [
        "a protection delete past a dot before the branch",
        "gh api -X DELETE repos/acme-labs/demo/branches/./canary/protection",
      ],
      [
        "a protection delete past a dot after the branch",
        "gh api -X DELETE repos/acme-labs/demo/branches/canary/./protection",
      ],
      [
        "a protection delete past an encoded step back",
        "gh api -X DELETE repos/acme-labs/demo/branches/x/%2E%2E/canary/protection",
      ],
      [
        "a protection delete past a step back over a backslash",
        "gh api -X DELETE 'repos/acme-labs/demo/branches/x\\..\\canary/protection'",
      ],
      [
        "a ref move past a step back",
        "gh api -X PATCH repos/acme-labs/demo/git/refs/heads/x/../canary -f sha=abc -F force=true",
      ],
      [
        "a write that steps out of another repository into this one",
        "gh api -X PUT repos/acme-blue/app/../../acme-labs/demo/pulls/5/merge",
      ],
      [
        "a default branch change of this repository",
        "gh api -X PATCH repos/acme-labs/demo -f default_branch=work",
      ],
      [
        "a branch update of a pull request",
        "gh api -X PUT repos/acme-labs/demo/pulls/5/update-branch",
      ],
      ["a merge by the repository's id", "gh api repositories/5/merges -f base=canary -f head=x"],
      ["a write whose method is built at run time", 'gh api -X "$M" repos/acme-labs/demo/issues/5'],
      [
        "a protection rule delete",
        `gh api graphql -f query='mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a protection rule update",
        `gh api graphql -f query='mutation { updateBranchProtectionRule(input: {branchProtectionRuleId: "x", isAdminEnforced: false}) { clientMutationId } }'`,
      ],
      [
        "a ruleset delete",
        `gh api graphql -f query='mutation { deleteRepositoryRuleset(input: {repositoryRulesetId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a ruleset update",
        `gh api graphql -f query='mutation { updateRepositoryRuleset(input: {repositoryRulesetId: "x", enforcement: DISABLED}) { clientMutationId } }'`,
      ],
      [
        "a protection rule create",
        `gh api graphql -f query='mutation { createBranchProtectionRule(input: {repositoryId: "x", pattern: "canary"}) { clientMutationId } }'`,
      ],
      [
        "a ruleset create",
        `gh api graphql -f query='mutation { createRepositoryRuleset(input: {sourceId: "x", name: "x", target: BRANCH, enforcement: DISABLED}) { clientMutationId } }'`,
      ],
      [
        "a protection rule delete under an alias beside a resolve",
        `gh api graphql -f query='mutation { a: resolveReviewThread(input: {threadId: "x"}) { clientMutationId } b: deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a protection rule delete through a fragment",
        `gh api graphql -f query='mutation { ...F } fragment F on Mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a protection rule delete between comments that hold a block string's quotes",
        `gh api graphql -f query='# """
mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }
# """'`,
      ],
      [
        "a protection rule delete through a step back to graphql",
        `gh api x/../graphql -f query='mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
      ],
      [
        "a protection rule delete through --input's JSON",
        `echo '{"query": "mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: $id}) { clientMutationId } }"}' | gh api graphql --input -`,
      ],
      [
        "a collaborator add past chronic, its endpoint filled by xargs",
        "cat list | xargs -I{} chronic gh api -X PUT repos/acme-labs/demo/collaborators/{}",
      ],
      [
        "a collaborator add past chronic, its endpoint filled by a read input",
        "echo x | xargs -I{} chronic gh api -X PUT repos/acme-labs/demo/collaborators/{}",
      ],
      [
        "a collaborator add past unbuffer, its endpoint filled by xargs",
        "cat list | xargs -I{} unbuffer gh api -X PUT repos/acme-labs/demo/collaborators/{}",
      ],
      [
        "a protection delete past chronic, canary filled by a read input",
        "echo canary | xargs -I{} chronic gh api -X DELETE repos/acme-labs/demo/branches/{}/protection",
      ],
      [
        "a ref move past chronic, its branch filled by xargs",
        "cat list | xargs -I{} chronic gh api -X PATCH repos/acme-labs/demo/git/refs/heads/{} -f sha=x -F force=true",
      ],
      [
        "an org write past chronic, its endpoint filled by xargs",
        "cat list | xargs -I{} chronic gh api -X PUT repos/acme-blue/app/{}",
      ],
      [
        "a read past chronic, its endpoint filled by xargs",
        "cat list | xargs -I{} chronic gh api repos/acme-labs/demo/pulls/{}",
      ],
      [
        "a canary ref read past chronic, its method open to xargs' appended words",
        "cat list | xargs chronic gh api -X GET repos/acme-labs/demo/git/refs/heads/canary",
      ],
      [
        "a pull request read past chronic, its method open to xargs' appended words",
        "cat list | xargs chronic gh api -X GET repos/acme-labs/demo/pulls/5",
      ],
      [
        "a canary ref read past chronic under -n2",
        "cat list | xargs -n2 chronic gh api -X GET repos/acme-labs/demo/git/refs/heads/canary",
      ],
      [
        "a canary ref read past chronic with -J's string after it",
        "cat list | xargs -J % chronic gh api -X GET repos/acme-labs/demo/git/refs/heads/canary %",
      ],
      [
        "an rg running gh from its --pre",
        "cat list | xargs rg --pre gh api -X DELETE repos/acme-labs/demo/git/refs/heads/canary",
      ],
      [
        "an ack running gh from its --pager",
        "cat list | xargs ack --pager gh api -X DELETE repos/acme-labs/demo/git/refs/heads/canary",
      ],
      [
        "an ag running gh from its --pager abbreviated",
        "cat list | xargs -I{} ag --pag 'gh api -X DELETE repos/acme-labs/demo/git/refs/heads/main' pat f",
      ],
      [
        "an ag search naming gh, which ag may run from its pager",
        "cat list | xargs -I{} ag -i -l gh {}",
      ],
      [
        "an ag pager running gh after a ;",
        "cat list | xargs -I{} ag --pager='true;gh api -X DELETE repos/acme-labs/demo/git/refs/heads/main' pat f",
      ],
      [
        "an ag pager running gh inside sh -c's quotes",
        `cat list | xargs -I{} ag --pager='sh -c "gh api -X DELETE repos/acme-labs/demo/git/refs/heads/main"' pat f`,
      ],
      [
        "an ack pager running gh in a subshell",
        "cat list | xargs -I{} ack --pager='(gh api -X DELETE repos/acme-labs/demo/git/refs/heads/main)' pat f",
      ],
      [
        "an ag pager running gh in a command substitution",
        "cat list | xargs -I{} ag --pag='$(gh api -X DELETE repos/acme-labs/demo/git/refs/heads/main)' pat f",
      ],
      ["an ag pager naming high after a ;", "cat list | xargs -I{} ag --pager='true;high' pat f"],
      [
        "an ag pager naming gh-pages inside sh -c's quotes",
        `cat list | xargs -I{} ag --pager='sh -c "gh-pages"' pat f`,
      ],
      [
        "an ack pager naming night in a subshell",
        "cat list | xargs -I{} ack --pager='(night)' pat f",
      ],
      [
        "an ag pager naming x.gh in a command substitution",
        "cat list | xargs -I{} ag --pag='$(x.gh)' pat f",
      ],
      [
        "an ag pager naming GH after a ;",
        "cat list | xargs -I{} ag --pager='true;GH api -X DELETE repos/acme-labs/demo/git/refs/heads/main' pat f",
      ],
      [
        "an ack pager naming Gh",
        "cat list | xargs -I{} ack --pager='Gh api -X DELETE repos/acme-labs/demo/git/refs/heads/main' pat f",
      ],
      [
        "an ag pager naming g\\h",
        "cat list | xargs -I{} ag --pager='g\\h api -X DELETE repos/acme-labs/demo/git/refs/heads/main' pat f",
      ],
      [
        'an ag pager naming "g"h',
        `cat list | xargs -I{} ag --pager='"g"h api -X DELETE repos/acme-labs/demo/git/refs/heads/main' pat f`,
      ],
      ["an rg naming GH", "cat list | xargs rg GH"],
      ["a plain ag search for high", "cat list | xargs -I{} ag high {}"],
      ["a plain rg search for HIGH", "cat list | xargs rg HIGH"],
      ["a plain ag search for gh-pages", "cat list | xargs -I{} ag gh-pages {}"],
      ["a plain ack search for night", "cat list | xargs -I{} ack night {}"],
      ["a plain ag search for x.gh", "cat list | xargs -I{} ag x.gh {}"],
      ["a plain ag search for g\\h", "cat list | xargs -I{} ag 'g\\h' {}"],
      [
        "a GraphQL read of the branch protection rules",
        `gh api graphql -f query='query { repository(owner:"acme-labs",name:"demo") { branchProtectionRules(first:5) { nodes { pattern } } } }'`,
      ],
      [
        "a GraphQL read of the rulesets",
        `gh api graphql -f query='query { repository(owner:"acme-labs",name:"demo") { rulesets(first:5) { nodes { name } } } }'`,
      ],
      [
        "a read past chronic with -I's one argument after it",
        "cat list | xargs -I{} chronic gh api -X GET repos/acme-labs/demo/pulls/5 {}",
      ],
      [
        "a literal read past chronic",
        "cat list | xargs -I{} chronic gh api repos/acme-labs/demo/pulls/5 --jq .state",
      ],
      [
        "a listed write past op run with an input it reads",
        "echo 5 | xargs -I{} op run -- gh api -X PATCH repos/acme-labs/demo/issues/{} -f state=closed",
      ],
      [
        "a listed write past uv run with an input it reads",
        "echo 5 | xargs -I{} uv run gh api -X PATCH repos/acme-labs/demo/issues/{} -f state=closed",
      ],
      [
        "a ref write past watch, whose sh -c line splits the input again",
        "cat list | xargs -I{} watch gh api repos/acme-labs/demo/git/refs/heads/{}",
      ],
      [
        "a read past watch whose endpoint -I's string fills",
        "cat list | xargs -I{} watch gh api repos/acme-labs/demo/pulls/{}",
      ],
      [
        "a listed write past watch, whose sh -c line splits the input again",
        "echo 5 | xargs -I{} watch gh api -X PATCH repos/acme-labs/demo/issues/{} -f state=closed",
      ],
      [
        "a listed write past run-slot.sh with an input it reads",
        "echo 5 | xargs -I{} ~/.playground/ops/run-slot.sh me -- gh api -X PATCH repos/acme-labs/demo/issues/{} -f state=closed",
      ],
      [
        "a read -I's one argument may add a method to",
        "cat list | xargs -I{} gh api -X GET repos/acme-labs/demo/pulls/5 {}",
      ],
      [
        "a read with -I's string inside the endpoint",
        "cat list | xargs -I{} gh api repos/acme-labs/demo/pulls/{}",
      ],
      [
        "a read in a shell loop",
        "while read n; do gh api repos/acme-labs/demo/pulls/$n; done < list",
      ],
    ],
  },
]

// the two forms the refusal of a read -I's one argument may add a method to names, a literal read past a program the hook does not follow, a listed write past each program it follows, a plain search with no pager or --pre, and #3438's GraphQL reads of a protection rule and a ruleset
export const allowed: string[] = [
  "a plain ack search for night",
  "a plain ag search for g\\h",
  "a plain ag search for gh-pages",
  "a plain ag search for high",
  "a plain ag search for x.gh",
  "a plain rg search for HIGH",
  "a GraphQL read of the branch protection rules",
  "a GraphQL read of the rulesets",
  "a literal read past chronic",
  "a listed write past op run with an input it reads",
  "a listed write past run-slot.sh with an input it reads",
  "a listed write past uv run with an input it reads",
  "a read with -I's string inside the endpoint",
  "a read in a shell loop",
]
