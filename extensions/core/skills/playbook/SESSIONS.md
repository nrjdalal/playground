# Sessions

The commands behind the factory's lifecycle, for the sessions it runs in herdr.
A session's place is its herdr pane, labelled with its name ([SPAWN.md](SPAWN.md#--runtime-herdr-and-restore)); sessions that work together share a workspace, each in a pane of its own, so a command aimed at one session names its pane.
Sessions run in bypass-permissions mode, yet some commands still prompt (`rm`, an `sh -c` wrapper) and a subagent may not inherit bypass, so a session can sit waiting on a prompt.

## Spawn

1. Pick the name: `bun run name <kind>` in the Playground checkout prints a new one, `<id>-<kind>`, a 6-letter id that no roster entry, ended ones included, no registry file and no backend pin holds, then the session's kind, as `k3m9px-worker` (a reused name would bring back an old session's history, a bloated context).
   In a worktree with no `node_modules` yet (a fresh `--in` one before its `bun install`), run it from the main checkout as `bun run --cwd "$PLAYGROUND_REPO" name <kind>`, since the script imports `@packages/config/kinds` through `node_modules`.
   Every new session takes one, a checker with an id of its own: spawn.sh writes its worker into the roster's `worker` key, which nests it under that worker.
   spawn.sh takes lowercase words joined by hyphens that give the kind its mode names, as `<id>-<kind>` or an old `<kind>-<words>` (the Dashboard capitalises each word it can see, so `probe-anne-liaison`, never `probe-anneliaison`), and refuses a name that gives no kind or another (`k3m9px-reviewer` started as a worker).
   Give a worker its title with `--title "<title>"`: plain words of up to 40 characters saying what it does, which the sidebar shows in place of its first ask; spawn.sh refuses a worker without one.
   Keep it to 32 characters, so `Review: ` before it still fits the roster's 40.
   A checker takes `Review: <worker's title>` or `Test: <worker's title>` from its worker's roster row by itself, so a checker's start needs no `--title` while its worker has one.
   A runner's title is its own name: a new one whose roster row holds none takes it, as a probe takes `Probe: <word>` for a `probe-<word>` name and `Probe of <its manager>` for an `<id>-probe`, so neither row shows its first ask, and it takes no `--title`.
   A lead or manager also starts under its `sessions.names` name (`builder`, `dispatcher`, `ops`, `planner` by default, the second dispatcher the dispatcher's with `-2`), an old name `sessions.aliases` maps to its kind, `optimizer`, or one the roster gives its kind, and a resume keeps whatever name the session has.
   A session started under an old name (`worker-brave-otter`, `reviewer-brave-otter`, `probe-sdk`) keeps it, and a checker spawned again for a PR takes the name it had (**rounds**).
   A session respawned after a restore takes the name of the session it replaces, since it starts fresh from a handoff rather than resumed.
   Live means `ListAgents` lists it or `herdr pane list` shows a pane running it; a roster entry, or a resume record in `~/.playground/resume`, proves nothing about life.
   Done when the name is one `bun run name <kind>` printed, or one of the names above that the session keeps or takes, and no live session holds it.
2. Spawn a new session only for a chore that needs its own context; a short job (a probe-sized check, a one-off script) runs as a background task in the session that wants it.
   Run spawn.sh by its absolute path, `"${PLAYGROUND_REPO:?}/scripts/spawn.sh"` (every launch exports `PLAYGROUND_REPO`, the main checkout), from your own folder, so your shell stays out of the main checkout, where `no-main-checkout` refuses git moves.
   A worktree's own copy that differs from the main checkout's can lack a fix, so spawn.sh runs only `close` and `read` from it and refuses the rest, naming the path to run.
   A pane started by hand has no `PLAYGROUND_REPO`, so the `:?` stops the call with its name; set it there to the main checkout as the factory's hooks find it: `export PLAYGROUND_REPO="$(dirname "$(git -C <any playground worktree> rev-parse --path-format=absolute --git-common-dir)")"`.
   Start it in the background that way, the one way a factory session starts another:
   the factory's `no-raw-spawn` hook refuses every cmux call but its help or version, a `claude --resume` or `--continue`, and every herdr call but its reads (`get`, `list`, `read`, `agent wait`, `pane wait-output` and the like)
   and a scratch world's of the session's own ([scripts/README.md](../../../../scripts/README.md#spawnsh)),
   naming the script; type every program by its literal name, since one held in a variable (`$V integration add`) reads as herdr when a herdr command group follows it.
   A lead starting a checker runs `roster.ts assign <checker> "Review: <its worker's title>" <task> worker=<live worker> pr=<PR url>` (`Test: ` for a tester) before spawn.sh, since spawn.sh writes `worker=` only for a worker's column and roster.ts refuses a checker's PR with no live worker (step 4).
   A column start names its spawner's pane as `$HERDR_PANE_ID`, which herdr sets in every pane's shell.
   `--account` takes the login's full email, never its domain alone, since one domain can match two logins, and a brief template's start resolves it into `$acct` in the start script ([SPAWN.md](SPAWN.md#--account)).
   A worker that only reads (research, a fetch, an investigation) starts with `--reads-only` ([SPAWN.md](SPAWN.md#capacity-gate) holds the gate it passes), and its brief bars every run-slot run (a build, a suite, a type check, an install), since its start took no room.
   Read [SPAWN.md](SPAWN.md) for the command of the mode you start (a worker, a runner, a checker's or probe's column, a manager) and for each flag you pass,
   and before you act on a refusal: it holds the capacity gate, the launch line with its model and effort, the resume, `--account`, `--backend glm`, `--backend local`, `--runtime herdr` with `spawn.sh restore`, `--check`, `--sandbox`, and the role and settings every launch carries.
   Before a building worker's start, its lead makes its worktree, `<main checkout>/.claude/worktrees/<branch>` on a new branch from `origin/canary`, gives it an `.env` by the `dev` skill's Start, a no-stack chore's included, and starts the worker with `--in` that worktree.
   A worker's brief carries one `Class:` line, `opus`, `sonnet`, `haiku` or `local`, picked by brief-rush's model rule (`scripts/briefs/brief-rush.md`); spawn.sh sets the model and effort from it and refuses a brief without one.
   A session that tests a model takes it at its start, by `--model`, never by `/model`, which writes the user's settings file and so changes the default of every later session on the machine.
   spawn.sh refuses a building worker whose folder is the main checkout, or any folder under its `.claude/worktrees/` with no `.env`, another repo's clone included, and its refusal prints the commands that make both;
   a worker on another repo's clone starts `--in` a Playground worktree beside the clone ([SPAWN.md](SPAWN.md#modes)), and a worker that only reads starts with `--reads-only` wherever it is.
   Done when the worktree is on its branch and holds an `.env`.
   A worker moved to another worktree is paused, closed, then started again under its name with `spawn.sh worker <name> <brief> --in <worktree>`, since a message leaves its next resume in its old folder, and its own `claude` process keeps working in the folder it started in, so `playground rm` refuses that worktree as held by its pid until the fresh start;
   spawn.sh refuses a building worker's resume in a worktree of the main checkout whose branch is not the one its roster row names, naming the fresh start.
   A background loop around spawn.sh retries only a gate's refusal (load, memory, slots, capacity), which time clears, and stops on any other, such as a `--title` over 40 characters.
   Done when spawn.sh has printed herdr's `herdr pane <id> workspace <id>` line for the session, or a refusal you have acted on by its gate's section in SPAWN.md.

3. Brief it with `SendMessage` once `ListAgents` lists the name, writing the brief with writing-for-agents loaded (SKILL.md's **writing** rule).
   The brief carries its name and role, who it reports to, the task (for a bundle, its items and its test area, the pages and files it touches, and each `.agents/dashboard/<topic>.md` its item touches, since `.claude/rules/dashboard.md` holds only their pointers and ALWAYS lines; for a GLM or local-model worker it names that file too),
   the words the task came from quoted verbatim, the done criterion (the **gate** for a PR; a worker marks its PR ready at 5/5 through `bun run pr:ready <n>`, and the merge path marks a green draft ready itself), "load the playbook skill",
   an ETA with its first reply (**eta**) that counts the touched-green run (below) in each push's time: about 6 to 14 min for a code head and 3 to 7 min for a docs-only one (measured),
   for a GLM worker's brief that it paste the raw `date -u +%FT%TZ` output into every report, beside the ETA it computes from it, since brief-rush never reaches the GLM lane,
   and that it runs only commands that need no approval: one plain command per call, no `sh -c` or `bash -c` wrapper, no `rm`, no `cd` (absolute paths, `git -C` and `bun run --cwd` instead: inscope's zsh hook runs 1Password's `op` on every `cd` and new shell, prompting the owner's fingerprint)
   apart from the one at a worker's end (LIFECYCLE.md), which prompts once, the **signal** rule, a literal absolute path for `gh --body-file`, since `no-playground-leak` and `no-release-comment` each refuse a path built from a shell variable (`brief-rush.md` holds the three-call body edit), a scratch script written through the Write tool and run as `bun <path>` (new-worker.md says why),
   that a worker starts its fixture stack outside run-slot, only while it takes shots, since a command that never exits would hold a slot until it is stopped (**slots**), that a multi-stack ask (a bisect, an A/B) builds one stack at a time, and the **writing** rule: load writing-for-agents with the Skill tool before writing any agent-facing doc, a handoff included.
   A worker's brief has it read `~/.playground/handoffs/new-worker.md`'s Standing lines, which hold a worker's standing rules, so the brief adds only its item's own steps and rules.
   When a session reports a guard's refusal, tell every worker on the same task before anyone runs the same thing again, and tell the dispatcher at once when the guard is not one of ours.
   A premise in a brief or a plan about how a tool behaves (the folder a script starts a session in, what a flag or a hook does) cites the file:line it was read at plus the line quoted, such as `scripts/spawn.sh:13`, "its own workspace, this checkout or --in's folder", so a reader can grep for the quote once the file moves, or else its file:line at a named sha,
   and the lead's plan review sends back a premise with neither, since a folded change once rested on an unread premise about where `spawn.sh resume` runs and cost a round.
   A worker's brief says that any change under `web/next/`, a docs `.mdx` included, gets its tester's drive, posted as a `## TesterBot · PASS at <sha7>` comment, and that a visible one also gets the owner's card, by `.agents/shipping.md`.
   A guard's plan and its brief (a hook or a gate that refuses calls) each name its threat model as a closed list of literal forms (for a path guard: an Edit or Write tool call on the path, and a shell write, copy, move or delete that names the path literally),
   say plainly that a same-user session can still get past the guard by a form outside that list, and hold a Done when that names only forms from that list.
   The PR body states that list on a line that opens `Closed list:` (or `Allow list:`) in class words, each private form left out, and its sweep count as `N forms swept`, since the review script `state.ts pr` reads both and files a missing one as a blocking finding at round 1.
   On a private gap the body leaves the count out (code-review-loop).
   The lead keeps each private form that list cites in a mode-600 file of its own folder, copied there before the checker holding it ends ([LIFECYCLE.md](LIFECYCLE.md)'s auto-end line).
   A guard that reads a program started by a wrapper (`xargs`, `env`, `nice`, `timeout` and the like) names in its plan every wrapper option that changes what runs or what it runs with,
   such as xargs' `-I`, `-J` and `--replace`, whose replace string can stand for the program's own word, and `--process-slot-var`, which sets a variable such as `PATH` in the program's environment, since one PR's round 1 found two such bypasses its new reader had opened.
   A guard's brief tells its worker that it, and every harness it starts, tests each form only as data, through the hook's own `check()` or test entry point, and runs no recursive-delete form at all, since a form can name a path outside HOME, so pointing HOME at a scratch folder contains nothing.
   A guard's false positive that has a working form takes the docs path first: name the working form once, in the skill that hits it.
   A working form is one the refusal's own message names.
   A refused command moved into a file, another tool or another session is the same command, unless that message names the move.
   A loosening goes ahead only when no working form exists or the refusal recurs.
   Before you build a loosening, replay a rough version of it over the real calls (`bun run hooks:differential replay`, on a scratch branch that is never merged) and put the count of newly allowed calls in the plan and the brief; when the count is 0 and a working form exists, fix only the refusal's message or the skill line.
   A loosening that the count asks for starts as one exact line, read whole: plain words, with no quote, variable or glob, and nothing else on the line.
   Any other call gets the guard's answer from before.
   A list of what may stand near the call can never be complete, so it is never the shape.
   A loosening's plan and brief name the one class of forms it lets run, and every other form keeps canary's verdict, as the refused-forms harness (`tests/scripts/hooks/refused-forms/`) checks row by row.
   By round 3 on that guard, or at its reviewer's ask for a scope ruling, the lead narrows the PR to that list or moves the protection to a layer that parses no shell, since a guard asked to stop every form never closes: on 1 Nov one ran 16 rounds over 299 minutes, each finding one more shell form, then shipped refusing read-only awk.
   Every new guard or gate, and every fix to what an old one reads, states its shape in its plan before round 1: an allow list or a list of refused forms, that it fails closed, and which roles pass (for a command one role alone runs, an allow list of its subcommands checked against the launching process's role, as `launchAbove` in `packages/scripts/src/ship/yard.ts` reads it);
   the lead's plan review checks that line before the worker builds,
   since two guard PRs that reserved a command for one role each took 6 rounds, 4 to 5 of their 12 spent on lists of refused spellings that the final allow list or launch check made moot.
   When the plain form of a call always works, the plan tries the allow list first: it says what plain is, refuses the rest, and replays the real calls (`bun run hooks:differential replay`).
   It keeps that shape when no newly refused call is ordinary work.
   A worker starts its checkers in one step, once its PR's head is ready (its checks green at it): its reviewer always, but for a copy that needs none ([DISPATCH.md](DISPATCH.md), A copy of a reviewed change), and its tester (`bun run name tester`) with it when a tester's drive is due, since a reviewer started later left heads waiting over an hour;
   ops-sweep tells the worker's lead of a head ready 20 minutes with no review round and no live reviewer.
   A guard change's reviewer reads the local commit before the first push (code-review-loop, The review of a local commit): one from an earlier PR, that the lead names or resumes, since `spawn.sh` starts none without a PR.
   It stays that PR's reviewer: as the draft opens, the worker points its roster row at the PR (`roster.ts assign`).
   A re-test after a merge or a new head reuses the ended tester's clones under the same name, rolled onto the new head, a 0.6 s install measured, against the full install a fresh clone needs.
   Done when both are briefed, or the reviewer alone for a PR with no `web/next/` change, or neither for a copy that needs none.
   A worker's brief says that before a push it runs check-types through run-slot, marks its head green with `bun packages/scripts/src/touched-green.ts <its name>` (which runs the whole list `extensions/core/skills/code-review-loop/scripts/state.ts touched-tests <worktree> origin/canary HEAD` prints through run-slot, a docs-only head only the tests on it that can read a doc,
   `readsDocs` in `packages/scripts/src/touched-green.ts`), and leaves the full suite to GitHub Actions,
   whose checks on the head gate it (`Audit, Lint, and Build`, `test` and, on `factory.repo`, `GitGuardian`) (**ci**).
   A brief names a `CLOCK_AHEAD_DAYS=30` run only for touched test files outside `CLOCK_EXEMPT` (`packages/scripts/src/clock-exempt.ts`), since a run over exempt files alone runs nothing, a no-op its report names as one rather than a pass: on one PR all 3 files a brief named were exempt.
   A brief that has its session clone a repo no org guards places the clone under `.claude/worktrees/<name>` in the Playground checkout and has the session name the clone's path in its last report,
   since no automated cleanup reaches a plain clone but one a reviewer or tester made there itself, which its end takes (End, below) (two clones left in a session's scratch folder stayed behind), so its lead removes any other by hand with `playground rm --worktree <path>`,
   each linked worktree of the clone first, since `--worktree` refuses a clone whose `git worktree list` still names one;
   under the data folder (`~/.playground`, or an absolute `PLAYGROUND_DATA_DIR`) only the caller's own `scratch/<name>/` and `scratchpad/<name>/`, its own loose file in `scratch/` (below),
   its own settings files, each a regular file named as safe-delete's `SESSION_SETTINGS` lists spawn.sh's per-session builds (`factory-settings-400k-memory-<name>.json` and the closed sandbox's `factory-settings-sandbox-closed-400k-<name>.json`, under any backend, `manager-` or sandbox tag and window),
   a note directly in its own memory folder but `MEMORY.md` (a regular file), an ended session's whole `scratchpad/<folder>/` or `scratch/<folder>/`, a retired data folder whole (safe-delete's `RETIRED` list, `ci` today)
   and, for the Ops lead's session alone, a one-off folder in `ops/` whole (safe-delete's `OPS_FOLDERS` list, `searxng` today) clear,
   through a plain `playground rm <path>`, and every other path there stays refused;
   the ended folder, a retired data folder, a folder inside the caller's own `scratchpad/<name>/` (a ship rehearsal's two clones) and the caller's own temp folder (`/tmp/playground-<name>.*`) or a path inside it skip the 5,000-file tripwire and keep the 2 GB cap.
   A path in `scratch/` or `scratchpad/` stays while a process works in it or names it on its command line, and the refusal names that process: stop it by its own handle when you started it, or wait until the session that started it has ended, then run the delete again.
   A guarded org's clone goes where `scripts/briefs/new-reviewer.md` puts it, in the org's folder (code-review-loop says why).
   A worker's brief says that a PR holding a long-lived connection (a socket, a pub/sub subscriber, a retrying client), or taking a lease, a lock or another hold that outlasts the call that took it, puts code-review-loop's lifecycle table in its Evidence before round 1, one row per path from connect or take to close or release.
   A worker's brief says that a PR loosening a guard puts code-review-loop's refusal table in its Evidence before round 1: a `canary | head` row for each row it adds to `tests/scripts/hooks/fixtures/refused-forms/` or names in a source file's `allowed` list, and the refused-forms test's pass count at canary and at the head for the rest.
   The worker and the reviewer build that table from two runs: `bun run hooks:merge-canary` on the head, then `bun run test:file tests/scripts/hooks/refused-forms/` through run-slot with canary's guards checked out over the head's (`git checkout origin/canary -- scripts/hooks`, then `git checkout HEAD -- scripts/hooks` after).
   Each name that fails under "every refused form stays refused unless the allow list names it", and its twin "every refused form stays refused in its Codex shape", is a row whose verdict differs between canary and the head, and every row that passes keeps canary's.
   On 23 Nov, a run with the guards from before a PR that added three sources of rows failed 240 names, 120 rows in each shape, every one a row of those three sources (measured).
   A worker's brief also says that the worker sweeps every change to what a guard reads, one that only refuses more included, before the reviewer's first read and before each later round.
   It runs canary's hook and the head's over that fixture plus forms built from parts, each part of the call times each value it can take (a `source`, a function or alias defined in the same call, a name hashed in the same call).
   It first plants one looser answer and sees the sweep find it, then sends the reviewer the sha and the count of looser answers outside the plan's class, which is 0.
   The forms ask no real host: git uses local files alone (`GIT_ALLOW_PROTOCOL=file`) and `gh` has no sign-in.
   The worker fixes each form outside the class whose verdict differs, except a stricter one that the plan names, pinning each one canary refuses as a fixture row,
   since on 2 Nov the one hook PR that swept about 75 forms before round 3 found three classes there that the reviewer would otherwise have found one a round.
   The sweep is done when every form it ran outside the class gets canary's verdict, or a stricter one that the plan names, at the head under review.
   The body labels both counts apart, except on a private gap, where it leaves the sweep's count out: the refused-forms test's own result as `refused-forms/: N/M` passing, and the sweep harness's form count as forms swept, since on 2 Nov a body gave a harness's 1,248 forms as the test's pass count and round 1 filed it as a should-fix.
   A worker's brief says that CI starts only on a pull request into `canary`, so the worker opens its draft PR before it waits on CI, cites a run by its run id or link, and records its branch on the roster at its first push (ROSTER.md's It pushes its branch), so ops-sweep tells its lead when the branch goes 15 minutes with no PR.
   A worker's brief says that a docs-only worktree still runs `bun install` through run-slot before its first commit, since lefthook's hook runs the worktree's own `node_modules/.bin/lefthook` and the commit stops without it, while a review worktree that only reads needs no install.
   It also says that after a merge of canary that moves a path a test fixture uses, the worker points the fixture's reader at a missing path, confirms each fixture-reading case goes red, then restores the reader with `git checkout --`, since a reader that fails open passes a fixture at the old path.
   It also says that a worker that merges `canary` or its stack's parent into its PR keeps the merge commit a plain merge, holding its conflict resolutions alone, and lands each edit after it as a commit of its own, since code-review-loop scores an edit inside a merge as blocking, and that a stacked child takes its parent's final head, by DISPATCH.md's bundles.
   It also says that a stacked child retargeted to `canary` after its parent merges pushes a merge of `canary` before it asks for review, since on 2 Nov GitHub kept one retargeted PR CONFLICTING with no CI run while a local `git merge-tree` was clean, and only a push made it recompute.
   It also says that a worker still holding a staged merge of `canary` when its lead says a fix has landed there runs `git merge --abort`, merges the fresh `canary` and resolves its conflicts again, then runs `bun install` through run-slot before it commits the merge,
   since git takes no merge while one is staged and the merge commit's pre-commit build reads the `node_modules` the merged `bun.lock` installs,
   and on 16 Nov a worktree's pre-commit build ran its old `node_modules` (a Next.js under an advisory canary had already moved past) until the install.
   A lead's instruction or a reviewer's brief leaves any raise of a ratchet, or bend of a check whose own rule says it never rises, to that rule's owner, asked on the PR or directly, before the code relies on it, and lists one as agreed only with the owner's words quoted (23 Oct: a raise a brief listed as agreed reached 5/5, and the code owner blocked it).
   A worker started `--in` another repository takes that folder's MCP tools, so its brief names the capability it needs (search Slack, read Datadog logs) and has the worker find the tool with its own `ToolSearch` (21 Oct: a brief named a Slack tool by the factory's own server, and the worker found it under its folder's server).
   Playground's shared list of MCP servers is `~/.mcp.json`, for every Claude account.
   A brief whose output goes through a tool (an MCP tool, a page or doc editor) names that tool, and the session's first step finds it with `ToolSearch` and reports to its lead at once when it is missing, before any other work.
   A worker briefs its checker by filling a template: it copies `~/.playground/handoffs/new-reviewer.md`, or `new-tester.md` for a Playground PR, to a file in its own scratchpad, `~/.playground/scratchpad/<session name>/`,
   since the linked template is the main checkout's file and `playground rm` refuses a file at the data folder's top, fills each slot and passes that file to spawn.sh as `<brief>` by its absolute path (`~/.playground/scratchpad/<session name>/<file>`), since a relative one reads from the main checkout,
   and its end moves that folder to the trash (End, below).
   The fill rule: a slot is a word of capitals and digits with two underscores on each side, in backticks since the formatter turns a bare one bold, such as `__NAME__` for the session's own name, and a fill replaces those tokens alone, every one of them:
   a `sed` fill takes `/g`, since a slot can sit twice on one line (`__PR__` does in both templates) and a bare `s/…/…/` fills only the first, which spawn.sh then refuses as a slot left.
   So `<owner>/<name>` and every other angle-bracket word stays as written for the reader (22 Oct: a fill of `<name>` by `sed` also rewrote `--repo <owner>/<name>`), and a brief or template that names a token in its own text spells it in words (two underscores, NAME, two underscores), so a fill leaves that text alone.
   A brief that names an extension item's revision pastes its sha whole from `playground ext why <scope> <kind> <key>`, never typed or joined from two, since one brief's sha took its tail from the revision before.
   Fill the brief and read it back in one call, then run spawn.sh in a later call, once the read shows every slot filled: spawn.sh refuses a brief still holding a slot of its role's template, naming each one, and a fill a hook refused in the same batch as the spawn would leave one.
   The template points at code-review-loop, dev and ui-verify for every step, so the filled brief adds only what its PR needs beyond them.
   The reviewer template's `__SPEC__` slot, under its This PR heading, holds the PR's scope as the lead ruled it, the bar the review scores against and any harness the reviewer re-runs, so the reviewer scores the ruled scope rather than the issue's first Done when.
   Fill it from the lead's ruling and the PR body's scope, and where the lead ruled nothing beyond the ticket, say so.
   Unlike the other slots, the `__SPEC__` fill replaces the backticked token together with its backticks, since the spec runs to paragraphs that inline code would break; the template keeps the backticks only so the slots test, which wants every slot backticked, stays green.
   Done when the filled brief's This PR section names the scope, the bar and the harness, or that there is none, and spawn.sh starts the reviewer, since it refuses a brief still holding the `__SPEC__` token, naming it.
   The tester template carries no such slot, since a tester drives the diff's surfaces and posts PASS or FAIL, the `tester` gate on a `web/next/` diff, not a score against the scope.
   A probe's brief adds that it ends by telling its spawner it is done, so the spawner closes its pane (End).
   A probe's brief asks for no build, install or timing in a separate worktree, which its sandbox cannot write ([SPAWN.md](SPAWN.md#role-and-settings)'s probe line).
   A brief that has a script written for `/bin/bash` keeps it to macOS's bash 3.2.57, which stops on a fractional `read -t 0.5` (`invalid timeout specification`): wait in whole seconds (`read -t 1`), or run the script under zsh or bun.
   A rule that changes while a checker is live goes to it at once from its worker's lead by `SendMessage`, as an addition to its brief, since a checker that never heard of the change scores it as a finding (12 Oct).
4. Record the start by [ROSTER.md](ROSTER.md)'s start rows (a session respawned after a restore, by the respawned-session row, which keeps the entry's work).
   A worker that spawned a checker adds `pr=<its PR's URL>` to the checker's entry beside the `worker=` spawn.sh wrote, which the Dashboard nests it under its worker by.
   A checker's next PR goes on its row with `roster.ts assign <checker> <title> <task> worker=<live worker> pr=<PR url>` whenever its row's `worker` is unset or ended, since the checker reaper ends a checker whose worker has gone (`checker-worker-gone`).
   roster.ts refuses `prs+=`, `prs=` or a new `pr` on such a row, spawn.sh's restart of an ended checker included, naming that assign.
   A checker whose worker has ended reports to that worker's lead by its kind, as playbook's Chain says ([SKILL.md](SKILL.md#chain)).

Send the brief with `notify_when_idle: true`, so its next idle arrives as a notice.
Done when `ListAgents` shows the session busy on the brief and the roster shows the task.

## Fix pushes and nits

A reviewer's round sorts its findings into blocking, should-fix and nits; the worker's answer follows these rules, so a PR's rounds stay short and its nits land where they cost nothing.

- A fix push carries only blocking and should-fix items, plus a merge of `canary` (below), and a body-only fix is a `gh pr edit` with no push, so a push always moves the head for a reason the reviewer named.
  Answer a round you push nothing for, a body-only fix included, with one `SendMessage` asking your reviewer for a score at the same head, since its waiter wakes on a push or a close alone.
  Resume first a reviewer auto-end has closed (End, below).
- A fix push merges `canary` into the branch, and the touched tests (code-review-loop's **The touched tests**) run green on that merge before you ask for the next round, since every round opens with code-review-loop's merge check (its step 2), and a conflict or a test red only on the merge ends that round as one blocking finding with no full read.
  A test red beside the others and green alone gets one issue in place of a second rerun, as code-review-loop's step 2 gives a `BATCH-RED`, opened by you when you see it first, else linked to your reviewer's; on a work-org PR, you send it to your lead, who sends it up the chain (**tickets**), and the lone run's output is that run's own console output.
  On a branch whose diff touches a hook bundle's input, make that merge from a clean tree with `bun run hooks:merge-canary` (`packages/scripts/src/hooks-merge-canary.ts`), then check `git status` is clean before you ask for the round, since a plain merge can join a bundle by text into a broken build.
  The script takes canary's side of each conflicted bundle in `scripts/hooks/bundled/` and rebuilds the bundles in a commit of their own (`scripts/hooks/README.md` holds it whole).
  When `bun.lock` is the only conflict, take canary's lock (`git checkout origin/canary -- bun.lock`), run `bun install` through run-slot to make it again, stage it (`git add bun.lock`), and commit the merge.
  Then check that `git diff <tree> HEAD -- . ':!bun.lock'` prints nothing, `<tree>` the first line of `git merge-tree --write-tree origin/canary <the head before the merge>`, and read `git diff origin/canary HEAD -- bun.lock`: it holds all that this branch's own `package.json` changes ask for and nothing else, and name that check in the next round's message.
- Before each push, commit your edits and run `bun packages/scripts/src/touched-green.ts <your name>` in your worktree: it runs the whole list `extensions/core/skills/code-review-loop/scripts/state.ts touched-tests <worktree> origin/canary HEAD` prints, through run-slot, as the reviewer does, since it holds the tests that scan the repo,
  and for a docs-only head (Markdown and `.mdx` alone) only the tests on it that can read a doc, `readsDocs` in `packages/scripts/src/touched-green.ts`,
  which code-review-loop's **The touched tests** names in its fourth rule, beside the PR's own test files.
  It marks the head green in the worktree's git dir once every file passes, counting a file red by timeouts alone as passing when one rerun by itself passes, and lefthook's pre-push `touched-green` refuses a push of a `PG-` branch whose head carries no mark, naming the command.
  A scanner red first seen in review cost one PR its round 4.
- A fix push that changes a figure, row count or table the body's Evidence measured refreshes the body in the same update, its Evidence naming the new head, so every round opens on a body that describes the head it scores.
- When a scope ruling drops or changes an item, change the PR's title in the same update as its body (`gh pr edit <n> --title <title> --body-file <file>`), since the merge commit and the Changelog take the title: one PR merged under a title naming an item its ruling had dropped.
- Keep a nit only if it fixes a wrong statement, a misleading name or comment, or a real readability problem; drop a style-only nit with a one-line note.
- A head at 5/5 with green checks, and each PASS its diff calls for (the tester's, the new-user gate's), merges as it stands through `bun run pr:merge <n>`: run pr:merge from a worktree at origin/canary, or merge canary first, since its `code` gate refuses from a branch whose gate code (`GATE_CODE` in `packages/scripts/src/pr-merge/gates.ts`) canary has changed;
  fold each kept nit into the next PR that touches the same file, never a nits-only PR.
- Post one sort comment per PR, naming each nit kept, with the PR it waits for, or dropped, with why; it posts once, before or after the merge, since pr:merge marks a green 5/5 draft ready itself and, where `jobs.opsMergeTrain` is on, merge-on-ready can take it within a minute of its label (`packages/scripts/src/pr-merge/README.md`'s Gates).
- Apply a patch copied from a GitHub comment with `git apply --recount <file>`, since a comment's patch often carries stale hunk counts.
- A lead hands a reviewer's patch on by the reviewer's own path, its verdict comment or the file it saved, never as a copy the lead writes out again, since a rewritten copy lost the leading space of its blank context lines and failed `git apply --check`.
- A lead that names a PR a full hold (its own line in the held list, `packages/scripts/src/pr-merge/README.md`'s Holds and rulings) sends its reviewer the hold, then the resume, by `SendMessage`, as playbook's Chain sends a lead's word to a checker.
  The reviewer stops its push waiter with `TaskStop` until the resume (code-review-loop's step 8), so a push the hold did not expect opens no round; any other held line, an open card, the owner merging himself, a `"*"` line, a ship's freeze or a focus among them, holds the merge alone and is no full hold, so its waiters stay and its rounds go on.

Done when every finding of the round is fixed in the push, kept in the sort comment with its PR, or dropped there with its reason.

An extension repository's PR merges through `bun run ext:merge <owner>/<repo> <n>`, its worker committing on a branch other than `main` in its clone, as a `git commit` call of its own, then pushing that branch by remote and refspec (`git push origin HEAD:<branch>`) and its reviewer spawned for the PR's URL; done when the PR reads merged.
When its `owner` gate reads ✗, the line it prints gives the card for the dispatcher to post and the line for the PR's body; a new head needs a new yes.

An extension item's revision goes up with `playground ext put`, and its reviewer scores it with `playground ext score`.
A lead's hold on a put goes to the worker that put it, since a message cannot stop a score its reviewer already has in flight, and a reviewer in read mode rejects nothing: the worker rejects each proposed revision itself (`playground ext reject <scope> <kind> <key> <sha> --reason "<why>"`) and tells its reviewer, whose brief stops its next score.
A put on an item whose earlier revision is still proposed moves the proposal's head, so a score on the earlier one is refused (`the proposal is at <sha>, not <rev>; read it again`): put a stacked revision once the one under it is judged.
Build an extension item's test tree as copies from the rendered `~/.playground/orgs/<org>/<newest>/skills`, never symlinks into the store.

## Write a handoff

A handoff, for a respawn, a parked chore or a priority close, counts as written only once `TZ=UTC ls -l <path>` prints its file, and the report that names it quotes that line.
A handoff names the session's open items, each PR with its head, its next step and its own transcript path, which `ls ~/.claude/projects/*/<id>.jsonl` prints, `<id>` the session id in `~/.playground/resume/<name>.sh`, so whoever picks the work up can read there a detail the handoff dropped.
Before a handoff or a park, put each branch with commits no remote holds into a git bundle beside the handoff, one for each clone (`git -C <clone> bundle create <handoff path>.<clone folder's name>.bundle <branch> --not --remotes`, with a number after it where two folders share a name, naming every such branch of that clone), check each with `git -C <clone> bundle verify <bundle path>`,
and name in the handoff each bundle path and each branch with its head.
A frozen copy of a transcript, taken so a reader sees it as it stood, goes under the data folder's `scratch/<worker>/`, the folder of the session that takes it, and that same session removes it with `playground rm <path>`.
A hook can refuse the write and leave nothing on disk, so a session whose write a hook refused answers the hook and retries the same write before it reports.
Done when `TZ=UTC ls -l <path>` prints the file, `ls` prints the transcript path it names, the report quotes the `ls -l` line, and each clone with unpushed commits has a bundle of its own in the handoff, and `git -C <clone> bundle verify <bundle path>` passes for each bundle, or the handoff says no branch holds unpushed commits.

## Rename

A session takes its name at spawn (`claude -n <name>`), and that name is the one `ListAgents` and the dashboard show.
Nothing renames it later: typing `/rename` into its pane would read as the owner, and a `/rename` sent by `SendMessage` arrives as plain text, which Claude Code never runs.
Its pane's label carries that name too, and `spawn.sh close` and `spawn.sh restore` find the session by it, so the label stays as spawn.sh set it; the `no-raw-spawn` hook refuses `herdr pane rename`, which is no read.

The roster keeps the name the session took at spawn, since the dashboard pairs a roster agent with its session by that name.
Done when the roster and the pane's label both carry the name the session took at spawn.

## Check a session

A sweep reads each agent's state from four places:

- `ListAgents`: its row says whether the session is busy, idle or waiting, and its absence means the session is down.
- `herdr pane list`, run in a pane on the session's server: the pane whose `label` is the session's name has `agent_status`, which reads `blocked` while the session waits on a person, `working` while it runs, and `idle` or `done` while it waits.
- `herdr pane read <pane id> --source visible --lines 40` (raise `--lines` for more): what it waits on, a picker or a permission prompt; `visible` reads the screen as it shows now, where `recent` would scroll the session.
  A session on another server, such as a probe on `playground-probes`, reads through `spawn.sh read <name> [session-id]`, since `no-raw-spawn` refuses a herdr call carrying `HERDR_SOCKET_PATH`: it prints the last 200 lines of the pane spawn.sh opened under that name, found as `spawn.sh close` finds it, and writes nothing.
  A worker on another machine (its roster row's `machine`) reads the same way: `spawn.sh read <name>` runs the peer's own read over ssh ([SPAWN.md](SPAWN.md#a-worker-on-a-peer)), the sweep's one read of its state, since `ListAgents` and herdr here hold none of it.
- the session-state record at `session-state/<session id>.json` in the data folder: its `state` reads `working`, `idle`, `stuck`, `failed` or `usage-limit`.
  The way from a session's name to its id: the `~/.claude/sessions/<pid>.json` file that names the session holds its `sessionId`.
  A `stuck` or `usage-limit` record goes stale once the transcript holds a newer turn (`stateNow()` in `packages/config/src/session-state.ts` reads it as over), so the positive check is the record reading `working` with `at` after the send.

Before you call a local session stuck, read its model's /metrics, where running and waiting requests are above 0 and generation tokens per second are rising, not the pane's idle counter.
ops-session-resume's quiet line skips a working session the model serves for its first 45 minutes of quiet, counted from the moment it went quiet, and a session hung on a tool call is still flagged after that.
A 15-minute compaction on a local session runs with no tool call and is not stuck, and 6 requests at once is the model's compute limit, which is normal.

## Message a session

`SendMessage` takes a live session's name.
A send that reports `Failed to send` may still arrive, so a sender re-sends it once at most, its first line marked `re-send`, and a receiver drops a `re-send` copy of a message it already holds.
When the failed send went by name to a session `ListAgents` lists, that one re-send goes to the `uds:/tmp/cc-socks/<pid>.sock` address the session's newest message came from (its `from`).
The after-resume re-send ([SPAWN.md](SPAWN.md#resume)) takes the same `re-send` marker.
Before you report that a session is acting on your message, read its session-state record as Check a session reads it: a record still holding `stuck` or `usage-limit` holds the message unread.
Done when the send, or its one re-send, returns success.

`SendMessage` reaches the sessions of its own machine alone.
A session on the other machine, a probe or worker started over `spawn.sh --ssh`, takes `playground send <name> <text>` both ways: it queues `{at, from, id, text, to}` in the outbox's `ops-peer.jsonl`, which Ops' ops-peer-relay job copies to the other machine ([LIFECYCLE.md](LIFECYCLE.md#starts-and-ends)).
The session it names reads it through its own `playground alerts-wait <its name>` ([Keep the sweep running](#keep-the-sweep-running)) as `[ops-peer] <at> <from>: <text>`, so each side keeps its waiter running while the other lives.
On the machine the job runs on, Ops' drain also sends an `ops-peer` line to a session in that machine's registry, the backstop for one with no waiter, and leaves every other one in its file.
The send names what will read the line, and refuses with its reason (exit 2) a name nothing would read it for: one that ended, one it does not know, or a session of a machine with no Ops drain and no waiter of its own, which `SendMessage` reaches.
Three kinds of name queue instead, and it says that it does not know where they run: a reviewer or tester with no roster row here, since a worker on the other machine starts its own checkers there; a probe whose row names no machine; and, where Ops' drain has never run (the other machine or a new one), a name that no row, running session or earlier line of its own places.
Done when the send prints `queued <id> for <name>`.

## A headless run

A Claude session whose own toolset lacks a docs tool's MCP server writes that tool's pages through headless `claude -p` runs from `~`, which loads the server (`<server>` below, with its `<fetch>` and `<update>` tools; the path is a Claude session's alone, the **glm** rule).
Every run takes the shape the [no-headless-login](../../../../scripts/hooks/README.md#no-headless-login) hook's refusal gives: `CLAUDE_CODE_OAUTH_TOKEN` read from the Keychain item its account names, `PLAYGROUND_ROLE=<your role>` and `env -u CLAUDE_CONFIG_DIR -u ANTHROPIC_API_KEY`.
Every run also carries `--permission-mode dontAsk`, since the machine's bypass default leaves `--allowedTools` blocking nothing, and puts `--allowedTools` last, after the prompt, since that flag takes every word after it.
A run from `~` loads none of the factory's hooks, so `dontAsk` with `--allowedTools` is the only limit on what the run writes.
The write run's `--allowedTools` is `"mcp__<server>__<fetch>,mcp__<server>__<update>"`, and its prompt tells the run not to quote the page text in its reply, which a safety-classifier cut-off otherwise stops mid-way.
Before the write, the worker takes the backup itself, in a first, fetch-only run whose `--allowedTools` carries `mcp__<server>__<fetch>` alone and whose prompt calls `<fetch>` on the page and replies with nothing, on `--output-format stream-json --verbose`:
the worker copies that call's `tool_result` content into `<scratchpad>/backup-<page id>-<utc>.md`, reading the page into neither its own context nor a message, and the model never repeats the page, so a reply cut-off has nothing to stop.
The backup outlives a stop because the worker writes the file, not the run.
The worker writes nothing until the fetch call's `tool_result` carries no error and the file passes `test -s` and a grep for the page's id; a cut-off, an empty file or a missing id means no write, and the worker reports it.
After the write, a second fetch-only run copies the page to an after-file the same way, and the worker checks the after-file with a grep for the change.
When the write stops or the after-file does not hold the change, the next write run restores the page from the backup piped on its stdin, and a third fetch-only run copies the page to a third file, which passes the backup's checks (no error in its `tool_result`, `test -s`, the page's id) before the worker greps it for the change gone.
The worker reports each write's read-back, and each restore with the after-file's check and the third file's.
Done when the after-file holds the change, or, after a restore, the third file passes the backup's checks and shows the change gone, with the restore and both checks reported.

## Answer a permission prompt

A manager answers the permission prompt its session's stuck alert names, by the key the alert gives its call (**unstick**), the session-state hook's alert or ops-unstick's alike:

```bash
playground picker <session> allow <key>
playground picker <session> deny <key> "<why, and the simpler shape to run instead>"
playground picker <session> allow <key> --rule <name>
```

When a standing rule settles the answer, add `--rule <name>`, the name `playground rules` lists it under with a hyphen for each space (`--rule local-page`), to either form; picker refuses a name no rules file holds and presses nothing.

Allow presses Yes once in the session's herdr pane while its prompt shows that call, a subagent's command included; deny presses No (Escape), and the relay sends the session the reason.
In a main session a deny ends the turn, so send the reason with `SendMessage` right after it, since the relay can take 5 minutes.
A subagent goes on by itself.
A hook's confirmation prompt is a permission prompt too, and so is one whose long command Claude Code clips at the pane's top: picker then matches the rows still showing to the end of the call's command.
A call can reach the session's transcript after its prompt is up, so picker then reads a Bash command from the call's alert, and presses only when the prompt shows that command whole; a file edit or a web address stays refused until the transcript holds its call.
Each answer is a line in `ops/picker.log`: the time, the manager, the answer, the session, the command's first 120 characters and, with `--rule`, `under **<name>**`, which a deny's message to the session names too.
Done when it prints that line; it refuses any caller but the session's manager or the primary dispatcher, a deny with no reason, a dispatcher's session, a session in no herdr pane, and a key no waiting call or shown prompt matches.
When it finds no call waiting with the key, try again in a few seconds; when it says so again, or the prompt is not for the call, wait for its next alert.
An ops-unstick alert that says picker cannot answer the prompt found no waiting call surely its own, and names the close and resume below.
Picker also refuses a prompt that may be another waiting call's, as a subagent's file or URL prompt always is while its parent waits, and as another alerted command of the session can be.
It reads the sessions, transcripts and alerts of its own machine alone, so it refuses a session whose Claude runs on another one.
A herdr pane takes no key from your hand, since `no-raw-spawn` refuses every herdr call but a read, so end that prompt by a close and a resume under the session's name:

```bash
"${PLAYGROUND_REPO:?}/scripts/spawn.sh" close <session>
# the exec line ~/.playground/resume/<session>.sh holds, whole but its exec, so the session keeps its account, model and effort
<that line> --brief <a file under ~/.playground of the reason and the simpler shape to run>
```

The session comes back by its session id with its transcript, and the prompted call never runs.
Done when the session works again from its brief.

## Keep the sweep running

A lead keeps two cron jobs in its own session:

1. The sweep: `CronCreate` with `cron: "*/15 * * * *"` and the sweep as its prompt, which starts with `playground sweep <your name>` ([SWEEP.md](SWEEP.md)).
2. Its renewal: recurring jobs lapse after 7 days, so `CronCreate` with `recurring: false` 6 days out, whose prompt deletes the sweep job (`CronDelete`), creates it afresh, and schedules the next renewal.

Done when `CronList` shows both.
A lead's new session creates both again.
Ops, when it slows or pauses its own sweep on purpose, a usage squeeze, maintenance or a ruling, writes `~/.playground/ops/sweep-hold-until` one future ISO 8601 time with its zone, so ops-tick's relay watch and Ops' stale-sweep line stay quiet until it passes,
and the Builder does the same in `~/.playground/ops/sweep-hold-until-builder` for its own stale-sweep line alone (each lapses on its own, and a missing, empty, past or unreadable time, or one more than 6 hours ahead, leaves its watch on; [LIFECYCLE.md](LIFECYCLE.md#starts-and-ends), the relay watch).

Every manager (the dispatcher, the Planner, each lead and the Optimizer) also keeps one background task waiting on the outbox for lines addressed to it, so a stuck session reaches it in seconds rather than after the relay's turn (**unstick**), and a late sweep reaches Ops, then the dispatcher, the same way.
It reads its stuck alerts first (ops-stuck-alert.jsonl, where a session's own hook queues them and ops-tick's relay watch its late-stop line), then every other job's line, such as a firefighting heads-up to the Builder:

```bash
playground alerts-wait <your name>
playground alerts-wait <your name> --quiet '<pattern>'
```

Its line leads with its queue's `[ops-<job>]` tag, as the relay's copy does.
A manager that wants fewer wake-ups adds `--quiet <pattern>` and writes no loop of its own: a matching line goes to the batch log in the data folder and the wait goes on,
and a line the code's must-wake list names (a message or an Inbox answer from the owner, a due or late ship, a stuck or failed session, a plain call that does not get through the guards, no skill name for the leak guard to read, a memory brake held past its limit, a peer, job or runner down, a failed user timer, an unreadable heartbeat, timer list or roster) always returns,
since `--quiet` refuses a pattern that matches one.
Run it with Bash `run_in_background`; when it exits it has printed one line: start it again at once, then act on the line, a stuck session's alert, a job's line such as a heads-up, or a late sweep's, whose line Ops answers by running its sweep or resuming the relay, and the dispatcher by resolving the stop, posting to the owner's Inbox only if it cannot.
A waiter started after time down skips the alerts queued over 5 minutes before it began and names how many, since the relay sends each, while a `playground send` line prints at any age, oldest first, since no relay sends it on the second machine;
while none runs, each alert also goes to Ops to send on, which is fast only while Ops' own waiter runs, so each line to Ops names Ops' restart while it does not.
A worker a probe on its own machine reports to keeps no waiter, and its probe's alert comes by the relay alone; a probe on the other machine reports by `playground send`, so its spawner keeps a waiter while it lives ([Message a session](#message-a-session)).
Each waiter keeps its own cursor (`alerts-wait/<name>` in the outbox), so a printed line is not printed again and a line addressed to another session waits for that session's waiter; Ops' `cursor.json` stays the drain's.
A waiter ends with the session that started it, taking no line and exiting 3, so it never holds that session's worktree.
A manager's stop with no live waiter is refused once, naming its restart ([no-chat-question](../../../../scripts/hooks/README.md#no-chat-question)), and an owner WhatsApp line the dispatcher has not answered in a minute goes to Ops to send on when its waiter neither runs nor has handed it an alert since the line came.
Done when the task is running; the relay sends only the lines it did not print, so act on each one that reaches you.

## Wait on a signal

A lead waits on the signals the **polling** rule names, never a `sleep` loop or a repeated `gh` read.
A signal that stops coming may be the Mac asleep: read `pmset -g log | grep -E ' (Sleep|Wake) {2,}'` before you name a gap in a relay, a tick or a sampled series, and leave the sleep out of any rate.
A Monitor or watch script runs under zsh, which does not word-split `$list`: loop over literal values or write `${=list}`, since zsh reads `$list` as one item.
Run each measurement as its own background task, since a chained task signals only when the whole chain ends, and a stall in its first stage once stayed hidden for 41 minutes.
A wait on an owner step starts with two checks: the step's card is open in the Inbox as an ask the owner can answer, and its precondition can come true (whatever writes the file or state it waits on is running).
When either check fails, report it to your lead at once, since a dead waiter, one whose condition can never come true, waits for good: one sat about 3 hours on a file only a job that was off could write.
Wait on CI with `playground ci-wait <pr>` as a background task (`--repo <owner/name>` for a PR on another repo, such as a ZeroStarter PR, since it reads this repo by default), which polls the PR's head over REST every 5 minutes (the **github** rule's cap) until each check the base branch's required status checks rule or protection names,
or with no such list, on the factory's own repo, each check pr:merge needs whose workflow it has, exists there and has concluded, then exits 0 when all passed and 1 when any failed,
waiting too while a check's workflow run that started last is still going, and afresh on a head that moves, since a hand-written loop once read a check GitHub had not yet created as done.
With no such list, on another repo it waits on the newest run that was not skipped of `auto-check-build`, `auto-e2e`, `auto-test` and `cli-check`, each that the repo has, whatever their jobs are named, beside each check named `Audit, Lint, and Build` or `test` at the head, and a repo with none of the four exits 1.
A workflow counts only while its state is `active` and its file is on the PR's base branch, so a disabled one, or one only another branch ran, is skipped too, unless its check already has a run at the head; a read of the list or the base that fails skips nothing, and ci-wait waits on, naming the read.
It exits 1 at once on a PR that conflicts with its base, naming the merge it needs, since GitHub starts no CI run on one and a reopen starts none either; merge the base into the branch and push.
Before you report CI green, read the check-runs at the head sha once in the foreground (`gh api --paginate 'repos/<repo>/commits/<head sha>/check-runs?per_page=100'`, matched by `.app.slug`, since a head with the full suite has more than the 30 runs one page holds).
A background or Monitor event alone is not a green.
Done when every wait ends on a signal, each background task holds one measurement, every wait on an owner step has its open card and a precondition that can come true, every CI green you report was read in the foreground at the head, and every gap you name is checked against the sleep log.

## Answer a picker

Sessions in the chain ask by `SendMessage`, and `no-chat-question` refuses `AskUserQuestion` to a worker, checker, runner or probe, and to the dispatcher, whose decision goes to the Inbox.
A picker that shows anyway (a session the hook cannot place, or a lead's) sits in a herdr pane, which takes no key from your hand, as Answer a permission prompt says:

- When a rule or a sound default decides it, end it by that section's close and resume, with a brief that gives the answer.
- When only the owner decides it, give the resume brief the choice to post as an Inbox decision (**ask**), so the session carries on.
- When the owner is answering the picker in that pane or on the Dashboard, leave it to the owner and wait for the session's report.

Done when the session's state record reads `working` with `at` after the resume, or the owner has the picker.

## End

A worker on another machine ends by its lead's `spawn.sh close <name>` here once it reports its merge ([SPAWN.md](SPAWN.md#a-worker-on-a-peer)).
A finished worker, reviewer or tester ends automatically (`scripts/ops/optimizer/auto_end.ts`), so a lead ends one by hand only on a `Not ended` line, and reassigns or ends a worker on a `Kept` line:

- `pr:merge` and the train's land end the merged PR's sessions by their roster `pr`, right after the merge; a worker `assign` gave a next task holds no `pr` of it, a worker whose row's `branch` is another, existing branch with no merged PR stays,
  a checker whose worker's row names another PR is left to the sweep, which ends it once its own PRs are all merged or closed, and a session with another of its PRs open, its roster `prs` list's among them, stays here, and the sweep judges it.
- ops-tick's auto-end beat, every 5 minutes, ends a checker whose own PRs are all merged or closed, whatever its worker holds, or whose worker is gone with no live worker serving one of its open PRs (the rule in full: `scripts/ops/README.md`'s `optimizer/` entry),
  a worker whose PRs are all merged or closed and whose PR that closed last merged, an issue's URL among them never counting, unless its row's `branch` is another, existing branch with no merged PR,
  while one whose last closed unmerged is kept as `worker-pr-closed` and its lead asked to reassign or end it,
  as is one whose last merged while the data folder's `ops/capacity.jsonl` holds a worker start spawn.sh refused in the last 15 minutes, for 30 minutes after that merge at most, so the next lane finds it live,
  and a reviewer or tester not busy for 10+ minutes whose verdict stands at the head of each of its own open PRs.
  A reviewer or tester whose row holds an `eta` ahead of now stays until that time, its head scored or its worker gone, for 2 hours at most past its newest verdict at the head, or, with none, since it went quiet, while one whose own PRs are all merged or closed ends whatever its `eta`.
  A session's PRs are its roster `pr` and `prs` list, its open branch PRs, its worker's, and every PR its own or its worker's transcript links, so one still open keeps it; both of a checker's ends, merged-or-closed and verdict at the head, read its own alone, never its worker's.
- On both paths a worker whose status reads `shell` (a background task of its chore still running, such as a tidy after its merge) stays until that task ends, while a checker in `shell` ends by the rules above.
- Each end runs `spawn.sh close <name>`, then `roster.ts report <name> "ended automatically: <why>" endReason=<the check that ended it> status=ended`, the merged sha in the why (`endReason=merged` at a merge), so `spawn.sh resume` brings the session back only with `--force`,
  and sends its lead one line: its roster `lead`, else its worker's; an idle checker's goes to its worker alone while that worker is live, since the worker resumes it.
- Then it cleans each worktree the session used, one at a time (`cleanWorktree`), and the lead's line names what went and what stayed, with why; a checker ended idle keeps its worktrees for its resume.
  The worktrees a session used are each linked worktree its transcript ran in (for a checker, a `.claude/worktrees` folder counts only as its clone of one of its PRs or one it made), for a worker each worktree on its PRs' branches, and, for a checker, its clones in `.claude/worktrees/` that exist of each PR n of the main checkout's own repo in its roster `pr` or `prs`:
  a reviewer's `review-<n>`, a tester's `test-<n>` and `test-<n>-before` (`worktreesOf` in `scripts/ops/optimizer/auto_end.ts`).
  A checker's clones are also each folder its own transcript's `git clone`, `git worktree add` or `git worktree move` made, and that still exists, directly in a `.claude/worktrees` folder, whatever its name or its PR's repo: a linked worktree in any checkout's such folder, and a plain clone in `<main>/.claude/worktrees` alone; a folder it only entered or read is none of them (`madeBy`).
  The managers' `.claude/worktrees/leads`, where spawn.sh starts every manager, is the managers' alone (`LEADS_WORKTREE`): a worker resumed from it ends on its PRs' state, its own PR worktrees are still cleaned, and the managers' files there stay.
  A checker's end then takes the other kind's clones of its roster `pr` too, the ones an earlier end kept while this checker held them, once no other live reviewer or tester row in the roster names that PR as its `pr`, or, until that PR reads merged or closed, in its `prs` (a roster it cannot read keeps them), each through the same `cleanWorktree` checks (`cleanupLive`).
  Each clone's PR is read through that clone's own HEAD (`finishedAt`), so one clone's reading never holds or frees another.
  A clone is taken by its PR's number or by the command that made it, since a checker that reads it from outside it, as code-review-loop has a reviewer do, leaves no transcript `cwd` naming it, and a transcript that cannot be read cleans nothing, the clones included.
  A Playground worktree in `.claude/worktrees/` with uncommitted work, unpushed commits or work on neither canary nor a branch origin holds stays until `playground rm` confirms its PR has merged or closed (its own PR, by its branch or its exact head), or, for a checker's clone of that PR (`review-<n>`, `test-<n>`, `test-<n>-before`), its HEAD sits at or behind its own PR's merged head,
  then goes through `playground rm --worktree <path> --discard` whatever it holds,
  with no Inbox decision;
  `--discard` first writes its commits no remote holds, read live by `git ls-remote`, to a git bundle beside it in the trash, and another repo's such worktree stays.
  The live dashboard's checkout stays, by its branch.
  A worktree in a `.claude/worktrees` folder, a Playground one or another repo's, that a live session or a clone holds stays, where a hold by the merged PR's number alone, from the worker still merging it, does not count while the worktree sits at or behind that PR's head, or clean at a commit its base holds, as a `test-<pr>-before` clone made before the PR's last head does,
  nor does a row naming it by its branch or its own PR's number once that PR has merged or closed and the worktree sits at that PR's head (`playground rm`'s `freed by` line;
  commits past that head keep the hold, named with them), nor does any live row on a worktree sitting clean, detached, at a commit its base holds (`origin/canary`, or another repo's default branch).
  So a checker clears a clean clone of its own while its PR is open, which its worker's row holds till then, with `git -C <clone> checkout --detach origin/canary` (another repo's `origin/<default branch>`), then `playground rm --worktree <clone>`.
  A before-shot worktree's branch is named `before-PG-<n>-<slug>`, a tester's `test-<pr>-before` (`scripts/briefs/new-tester.md`), each with no worker id, since safe-delete's byId rule (`packages/safe-delete/src/index.ts`) keeps a worktree whose folder or branch holds a live session's id until that session's row ends.
  So does one a symlink outside it points into (another worktree's, a marked scratch folder's or a session scratchpad's, at its top level or one level into its `node_modules`), and its line names the first three links.
  So does a clone whose `git worktree list` still names a linked worktree, and its line names each.
  Any other whose `.turbo/dev.pgid` records a stack has it stopped first (`bun run dev:stop` there, whose refusal keeps it), so a clone with no record, a reviewer's with no `node_modules` among them, goes on with nothing to stop.
  Then it goes to the 7-day trash through `playground rm --worktree`'s own move, made in auto-end's process (`--pr <url>` at a merge), which keeps one a process holds,
  its `node_modules` folders and `web/next/.next` removed from the trashed copy, which a `bun install` rebuilds, and then loses its `playground-<worktree>-db` and `-redis` containers (`docker rm -fv`, each name matched whole, never the live dashboard's database) and its local branch.
  Another repo's worktree goes through `git -C <repo> worktree remove <path>` with no force flag, then `git worktree prune` and `git branch -D`; the main checkout is never one.
  A checker's plain clone in `<main>/.claude/worktrees` goes whole through `playground rm --worktree`, never `--discard`, with no branch to delete.
  Then it moves the session's leftovers to the trash, each whole: its `~/.playground/scratch/<name>/` and `scratchpad/<name>/`, its own settings files, each named as safe-delete's `SESSION_SETTINGS` lists spawn.sh's per-session builds, and on Linux each temp folder spawn.sh made it (`/tmp/playground-<name>.*`), so a session spends no turn cleaning up after itself.
  The lead's line gives each one's `playground rm --restore <id>`, which puts `scratchpad/<name>/` back over the empty folder a resume makes, for 7 days, or 1 at least on a disk under 50 GB free.
  Every move of an end, its worktrees' included, is charged to the ended session, so an end never spends its worker's minute under safe-delete's cap of 3 moves a minute (`removePath` in `packages/scripts/src/playground/rm.ts`).
  A move past the cap is carried to the next auto-end beat, which makes it before it ends anyone; a folder over the tripwire (5,000 files or 2 GB) stays whole, named in the lead's line, for the nightly clean (`scratch/<name>/`) or its lead's cleanup (`scratchpad/<name>/`, below).
  A `scratch/<name>/` or `scratchpad/<name>/` that a process still uses, such as a checker whose brief sits in it, is carried too, with no line to the lead: each beat tries it again, and the line of the beat that moves it gives the restore command.
  Still in use a day after the first try, it stays for the nightly clean, and one line to the lead names the process.
  A beat drops a carried leftover or worktree whose session's row no longer reads `ended` or `done`, or whose name a live session has, since that session's own next end takes it.
  While the live sessions cannot be read, a beat makes no carried move and tries each again, within the same day.
  A temp folder skips the file count, since hook test data fills one past 5,000 files, and moves whole up to 2 GB; one past 2 GB stays in place with a plain refusal and no alert.
  Any other leftover that a live process still runs in, by its working folder or a file it holds open (an orphan that outlived the session), stays, and the lead's line names its pid; off Linux it also stays while the process list cannot be read, and the line says so.
  Its `~/.playground/scratch/<name>/` and `scratchpad/<name>/`, each path resolved past symlinks, its own loose file in `scratch/` (below), its own settings files (Spawn's list, above)
  and a note directly in its own memory folder but `MEMORY.md` (a regular file) are the places `playground rm` clears there for that session alone, and every other path there stays refused,
  another live session's scratch included,
  but the ended session's `scratchpad/<folder>/` or `scratch/<folder>/` below.
  `playground rm` takes 3 removals a session a minute and refuses a 4th ("refused a 4th removal"), so a cleanup by hand removes one path a call, each with `--wait`, which sleeps until the next one is allowed (a reviewer in read mode gives no flag, and at most 3 removals a minute).
  A `scratchpad/<folder>/` or `scratch/<folder>/` whose session has ended, a real folder no live roster row names as itself or as `<folder>-<role>`, clears whole through `playground rm <path>`, so Ops clears it on its lead's word as it does a worktree.
  A session saves every download inside one of its own folders, `~/.playground/scratch/<name>/` or `scratchpad/<name>/` beside it; a loose regular file directly in `scratch/` named `<name>-*` or `<name>.*` is also its own, which `playground rm` clears, and every other loose entry there it refuses.
  A `scratch/` folder or loose `<id>-*` file, or a `scratchpad/` folder, left once its session is gone, with no live session, no roster row naming it that has not ended and no ended row naming it closed under 7 days ago, the nightly clean moves to the trash whole, past the 5,000-file tripwire ([LIFECYCLE.md](LIFECYCLE.md)).
- Guards: only a worker, reviewer or tester, not busy for 10+ minutes (a reviewer or tester whose PRs are all merged or closed once it reads `idle`), with no uncommitted or unpushed work in a worktree it used (the main checkout, where every session starts, is not one, nor a Playground worktree whose PR `playground rm` confirms merged or closed, nor a checker's clone of a PR (`review-<n>`,
  `test-<n>`, `test-<n>-before`) whose HEAD sits at or behind its own PR's merged head,
  which the cleanup discards, nor a clean folder whose commits its own merged PR holds); otherwise its lead gets a `Not ended` line saying why, and the session waits.
  The same reason goes out twice, then once as a fault with the count.
- A checker ended idle (a tester on its PASS alone) is resumed by its worker, or its lead when that worker has ended, on the next push, under the same name (**rounds**): `"${PLAYGROUND_REPO:?}/scripts/spawn.sh" resume <name> <dir> <session id> --force --pr <its PR's URL> --account <its account>`, or its extension item as `<scope>/<kind>/<key>` (the `--pr` rule is [SPAWN.md](SPAWN.md#modes)'s).
  Its `Ended` line gives the whole command: its folder and session id are the ones its resume record's exec line names, kept as placeholders beside a note naming the missing record when there is none.
  Its `--account` names the account its resume record (`~/.playground/resume/<name>.sh`) held before the close, its `# account:` line, else its exec line's `--account`, and the line leaves it out when the record names none, so the resume stays on the reviewer's own seat.

A session ends by closing its pane, so the workspace's other sessions live on, by the one it reports to, through spawn.sh, since the `no-raw-spawn` hook refuses `herdr pane close` to every factory session (herdr's socket has no access control):

```bash
"${PLAYGROUND_REPO:?}/scripts/spawn.sh" close <name>
```

A session does not close its own pane, since that kills its claude mid-call: it tells the one it reports to that it is done (a checker or a probe, its spawner), who closes it.
Before you close a checker by hand, read its roster entry and ask it which rounds it still holds, since it may be serving another PR (on one PR a reviewer closed mid-round).
It closes the one pane spawn.sh opened for that name, found by the label it set, on the server the session's resume record names (the factory's when the record has no `# server:` line), and prints `closed <name> (pane <id> on <server>)`.
A session whose start stopped before its runtime pin closes the same way while its resume record stands and one pane carries its label, its pin written as herdr first.
It refuses a session whose runtime pin reads another word or that has no resume record, a server that is down or a herdr that is not the pinned one, no pane or two panes carrying the label, and your own pane, quoting herdr's words when herdr refuses the close.
Of two panes carrying the label, `spawn.sh close <name> <session-id>` closes the one whose claude runs that session, and leaves the roster row and its close time to the other.
It sets the session's roster row to `ended` itself just before the pane closes, but leaves a parked row parked with its hold, so a restore that finds the session gone leaves it down, and puts the old status back when herdr refuses the close;
it leaves the pins and the resume record in place, so `spawn.sh resume` can reopen the session, setting the row back to `starting`, as any new start of that name does;
a reviewer or tester comes back with `--pr <the PR it serves now>`, which replaces the PRs its row lists ([SPAWN.md](SPAWN.md#modes), scripts/README.md's spawn.sh).

Record why it ended with `report <name> "<why it ended>"` (ROSTER.md, It ends).
`"${PLAYGROUND_REPO:?}/scripts/spawn.sh" resume <name> <dir>` reopens the session later if it is needed, in the folder it ran in, or anywhere with its session id after `<dir>`: a resume by name alone takes the id its resume record holds, else the one transcript in the folder naming the session, and refuses when neither gives one id,
and a row auto-end ended or one marked done comes back only with `--force` ([SPAWN.md](SPAWN.md#resume)).
A herdr session's end is its roster `ended`: with any status but done, ended, parked or paused, `spawn.sh restore` brings it back after the server's next restart.
Done for a herdr session when `bun run --cwd <dashboard checkout> verify ended <name>`, read-only against the live dashboard, which it finds through portless from that checkout (`.agents/dashboard/writes.md`), passes:
it reads the session Ended as the Dashboard does, the roster showing `ended` and no live session holding its name, and fails while live sessions or a herdr server could not be read.
A session that closes to be respawned after a restore ([SPAWN.md](SPAWN.md#role-and-settings)) records no end, since the respawned session keeps the entry, and comes back by Spawn instead, briefed with its handoff, since a resume brings the old context back.
