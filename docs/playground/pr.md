## What it does

`pr` writes a pull request's body to one template: a `## TL;DR` of a few bullets in [plain words](./plain-words.md) on top, then Summary, What Matters on a PR that changes code, Evidence and Merge Danger, with `## Links` last.
The template is the whole skill: it holds the shape and what each section is for, and leaves what goes in it to the session writing the body, so a body reads the same whichever session wrote it.

## When to reach for it

| You want                    | What happens                                         |
| --------------------------- | ---------------------------------------------------- |
| To open or update a PR body | the agent writes it in the template unprompted       |
| To type it yourself         | `/pr` puts the same template in front of the session |

## The template

Abridged from [its file](../../extensions/core/skills/pr/SKILL.md):

```markdown
## TL;DR

- <a few short bullet points by the plain-words skill: what changes, and why>

## Summary

<first 2 to 4 plain sentences: the problem, what the PR changes, why it works; then the picture, see Summary below>

<diagram, diff-sketch, or tree>

## What Matters

<PRs that change code: the code-only link, then one dropdown per code file, see What Matters below>

## Evidence

- **Before:** <screenshot/output/failing test run>
  **After:** <screenshot/output/passing test run>

<last in Evidence, on a PR with a shot or flow: the Before | After table, see Evidence below>

## Merge Danger

**Door:** <one-way or two-way>

<optional: description>

**Blast Radius:** <one-word description>

## Links

<tickets, issues it closes, docs, related PRs; a ship-now PR not titled fix( adds a line opening Owner ask: with the owner's Inbox #i id, PG issue or quoted words>
```

The body keeps the template's order on every repo, `## TL;DR` first and every measurement under Evidence, whatever a brief says, and on a repo whose owner `release-owners.json` lists, the `no-release-comment` hook refuses a body that opens with anything else,
and a `gh pr create` or `edit` body that lacks a template heading ([scripts/hooks/README.md](../../scripts/hooks/README.md#no-release-comment)).
The first TL;DR bullet is load-bearing: the Changelog reads a merge's line from it, and the body gate in `bun run pr:merge` and merge-on-ready reads the body against the template it sits in.
On any repo, Summary opens with 2 to 4 plain sentences (the problem, what the PR changes, why it works), then the picture, a diff, a tree or pseudocode, with its own one-line note when it needs one.
On every PR with a shot or a flow, on any repo, Evidence ends with a Before | After table, after its text: an HTML table whose cells take `width="50%" valign="top"` and whose images take `width="100%"`, so each pair lines up top to top.
Each pair sits under a label row, each video row comes first with its direct asset link on its own line, then a still row of one frame from each video at the same timestamp, then the screenshot rows; both sides of a pair share one viewport, scroll position and crop, and a browser's measure of the two boxes checks it.
Each screenshot row holds one page or state, large enough to read, and one big image of several pages goes in only when the point is how they look side by side.
Each shot is cropped to the changed region at the viewport size, the same crop on both sides, and stays under about 300 KB.
A PR whose only evidence is its CI run leaves the table out; [the skill's own Evidence section](../../extensions/core/skills/pr/SKILL.md) holds the form.
What Matters, on a PR that changes code, opens with the link to the commit that holds the code alone, then one dropdown per code file with its +/- counts and its diff; [the skill's own What Matters section](../../extensions/core/skills/pr/SKILL.md) holds the form.

## Common questions

**Why is this skill someone else's?**
It is upstream's `pr` skill with a TL;DR, an order rule, a Summary pointer and rule, a Before | After table, a What Matters block and section, an Evidence note and a Links block added; core's NOTICE and the skill's CREDITS.md name its source and its credits, and a drift test holds the file to upstream plus those blocks, so an edit beyond them fails `bun run test`.

**What may a review change about a body or the template?**
Nothing in the template: it is settled by the owner, and [code-review-loop](./code-review-loop.md) scores only that a body fills it and speaks in what the owner sees.

## It's working if

- The PRs you open read in the same sections, What Matters only when they change code, and a reviewer finds the proof under Evidence and the risk under Merge Danger without asking.
- You see a PR's before and after side by side at the end of its Evidence, each pair lined up top to top, videos playing in the table itself with no comment to scroll to.
- A merge's Changelog line comes straight off the TL;DR with no second write.
- A body whose code reads live machine state shows one read-only run of that code on the live layout, its output beside the injected stub, under Evidence.

## Where it fits

Every skill that opens a PR leans on it: an org's ticket skill, in its extension, writes its PR bodies with it, and [code-review-loop](./code-review-loop.md) reads a body against it before it scores.
