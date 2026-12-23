Patch a bug you can reproduce in a tool we use upstream when its project takes contributions: review an open fix with your reproduction, else open a PR with a test, and carry a merged fix here at once; read this file before posting.
A fix only here dodges the bug and lets it back on the tool's next update, while a fix upstream removes it for every user.
The work goes to a Claude worker through the build lead, with the reproduction in its brief, and the worker reads the project's contribution rules first.
Its public text is plain and technical and names nothing of ours: no tool, session, team, company or person.
Its PR body takes the pr skill's template (TL;DR, Summary, Evidence, Merge Danger, Links) unless the project's own template or contribution rules ask for another, which then wins, and it leaves out the attribution footer our tooling adds, since that line names a tool.
A review of another author's PR keeps our own PR whole: it offers none of our fix into theirs and never says ours can close, so each of our PRs merges as our own.
When a bug hits us and its fix is on the project's main branch or in a tag, carry that fix at once as a local patch, linked to the upstream commit, and drop it in the dependency bump that ships it, since the bug keeps hitting us until a version carries the fix.
A fix that is only an open pull request is carried on the dispatcher's yes alone, after the worker and the reviewer have each read its whole diff.
A Bun repo makes the patch with `bun patch` and registers it under `patchedDependencies`, with the upstream link and when to drop it in its dependency notes, as ZeroStarter does (`.github/patches/`, listed in `.github/notes/dependencies.md`).
The worker reads other authors' branches and issues and runs only the project's own `main` and tags, so the one outside code that runs here is an open pull request's fix carried on the terms above: the dispatcher's yes, after both have read its whole diff.
The dispatcher reads the exact text before it posts, and the report carries the upstream link.
