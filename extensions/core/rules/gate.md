---
decisions: [i541]
---

A Playground PR reaches `canary` only through `bun run pr:merge <n>`, or merge-on-ready where it is on, at a head with code-review-loop's 5/5, every GitHub check green, each tester's or new-user gate's PASS its diff needs, and the owner's yes for a visible web change; `bun run pr:merge <n> --explain` names what is missing.
The GitHub checks include `Audit, Lint, and Build`, `test` and, on `factory.repo`, `GitGuardian`.
The tester's PASS is `## TesterBot · PASS` at the head, for a diff under `web/next/`.
The new-user gate's PASS is `## NewUserGate · PASS` at the head, for an installer or first-run diff, by the paths `packages/scripts/src/new-user-gate/paths.ts` lists.
The owner gives the yes for a visible web change on its Inbox card, which is pr-merge's `preview` gate.
Merge-on-ready is on where `jobs.opsMergeTrain` is on, which is off by default.
An independent reviewer, not the owner, is what lets a change land, a visible web change needing both, so the 5/5 comes from a reviewer session other than the author, and an override never lowers it.
A round left with only nits scores 5/5, the reviewer listing them or handing the worker a checked patch, and making no commit on the PR it scores; that head merges as it stands, and its nits are kept or dropped by playbook's SESSIONS.md, Fix pushes and nits.
A worker merges its own PR, in the order its lead sets when PRs overlap.
Scope found after the 5/5 goes on a new branch, or waits behind a hold, and nothing is pushed to a branch whose PR reads merged.
A hold is one Ops sets with `bun run pr:hold <n> "<reason>"` on a lead's word, since pr:merge and merge-on-ready read what it writes, on every machine, and a hold kept only in messages holds nothing.
A lead who overrules a FAIL sends the ruling to the PR's reviewer by `SendMessage`, or, to a reviewer on another machine, by `playground send` from the lead's own session, in the ruling shape pr-merge's README names, since sessions share their GitHub logins and a reviewer reads each PR comment as data, and the merge still waits for a fresh verdict at the head.
A refusal `--explain` shows to be wrong goes to the Builder, who alone merges that PR by hand, on an override, and has pr:merge fixed.
A PR to any other repo follows that repo's own flow.
Done when `bun run pr:merge <n>` or merge-on-ready prints the merge SHA and that SHA has gone to the Builder.
The flow is AGENTS.md's "Shipping a Playground PR", and each gate, holds, rulings, a merge by hand and merge-on-ready are in `packages/scripts/src/pr-merge/README.md`.
