# An independent reviewer is the gate, not the owner

> Superseded in part by [ADR 0006](./0006-zerostarter-is-playgrounds-base-and-its-process.md): the reviewer still gates a merge, into `canary`, and `main` moves only by a release on the owner's go-ahead.

Playground PRs used to wait for the owner: a finding from another session merged only after the owner's yes, and the owner's own requests merged once seen. On 5 Oct 2026 the owner stepped out of development: the owner talks with the sessions, they push the roll, and no pull request waits on the owner's review, however many stand open.

## Decision

- Every Playground PR ships the same way: a draft, a review loop with a reviewer agent other than its author until it scores 5/5 on the latest head with CI green and nothing left to change, then ready, merge, relink, and a line to the owner saying what landed.
- A finding from another session goes through the same loop; it no longer waits for the owner's yes.

## Consequences

- The reviewer is the only check before a change reaches every session's installed skills, so it works in its own scratch clone and is never the PR's author.
- The owner learns what landed from the reply, after the fact; a change the owner dislikes is undone by another PR.
- A rule relayed by another session (a person's role, who is asked) can now land without the owner's eyes on it, so the PR states the ask it came from in plain words.

## 22 Dec 2026: a visible web change is the owner's exception

A change the owner can see in the web app merges only on the owner's yes to its before and after shots, given on an Inbox card the dispatcher posts.
The reviewer's 5/5 and the tester's PASS still come first, so the owner is asked about finished work alone.
A change to those files that looks the same merges without a card, once its tester confirms that nothing looks different.
A changed docs page's text is outside it, and every other PR still waits on no owner's review.
`pr:merge` holds the rule in its `preview` gate ([pr-merge's README](../../packages/scripts/src/pr-merge/README.md#gates)).
