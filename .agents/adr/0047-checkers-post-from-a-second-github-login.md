# Checkers post from a second GitHub login

Every session pushed and posted as one GitHub account, so a reviewer's or a tester's verdict on a PR read as its author grading their own work.
The owner chose to have reviewer and tester sessions post from a second account.

## Decision

- **A second login for checkers alone.** On a repo the gh account owns or `github.reviewerRepos` lists, spawn.sh starts a reviewer or a tester with `GH_CONFIG_DIR` at the data folder's `gh-reviewer`, so it posts from the login signed in there.
  Workers keep pushing from the `gh` account, which opens, replies to, resolves and merges the PR.
- **What the login may do.** Its verdict headers count on those repos wherever the `gh` account's count, and on no other repo.
  Every repo the `gh` account owns is covered with no entry, so `github.reviewerRepos` holds other owners' repos, such as an org's: a line for each new repo of the owner's own was upkeep nobody wanted.
  The `gh` account's login is the default config's, read once a process, and a failed read covers no owned repo.
  It gives no GitHub Approve review, since every gate reads the verdict header at the head's sha.
- **Both settings are guard keys.** `github.reviewers` and `github.reviewerRepos` decide who passes the merge gate, so a session's own write of either is refused and the owner approves each one.
  Both ship empty, which leaves every reader trusting the `gh` account alone.

## Consequences

- A login added to the list can post a 5/5 that merges a PR, so the list is the control, and the file that reads it is gate code.
- The second account needs write access to each such repo and its own `gh` sign-in on the machine.
