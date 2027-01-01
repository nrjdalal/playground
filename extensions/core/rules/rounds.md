One reviewer session serves a PR across all its rounds, spawned again under the same name only when it is down.
Its worker spawns it once and sends it each new head, since a re-spawn starts cold and reads the whole PR again.
ops-tick's auto-end ends a reviewer or tester not busy for 10 minutes with its verdict, a tester's a PASS, at the head of each of its own open PRs and no `eta` ahead of now on its row, which holds it 2 hours past that verdict at most, and tells its worker, who resumes it under the same name on the next push, or its lead when that worker has ended.
From round 2 the reviewer reads only the commits since its last scored head and the open findings, and keeps the whole-diff read for a 5/5 candidate.
SESSIONS.md's End section holds the auto-end, and code-review-loop's steps 2 and 4 hold the rounds' reads.
