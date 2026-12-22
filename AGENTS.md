# AGENTS.md

Guidance for AI coding agents working in this repository, a Bun monorepo: the `web/next` app, the `api/hono` service, and shared `packages/*` (auth, config, db, env, message, redis, safe-delete, settings), with build-only tooling in `packages/scripts`.
The canonical starter also carries the `packages/cli` npm binary and the `tests/` suite, neither of which a fork takes; this guide and every skill ship to a fork whole, rebranded to its name.
Start each task with the `codebase-map` skill to orient, then load the task skill that fits (see [Skills](#skills)).

## Workflow

- ALWAYS: Do every change in its own git worktree, never on the primary checked-out branch.
  Create it by absolute path under the main checkout's `.claude/worktrees/`, the folder beside the path `git rev-parse --path-format=absolute --git-common-dir` resolves to, so none nests in another worktree (one directory per worktree; never `/tmp`, home, or a sibling of the repo),
  and fork its branch from the latest `canary`: fetch first, then branch from `origin/canary` (`git fetch origin canary && git worktree add --no-track "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.claude/worktrees/<name>" -b <branch> origin/canary`, then `bun install` in it, which its git hooks need,
  through `~/.playground/ops/run-slot.sh <your name> --` in a factory session), so the change builds on current main, and set up its `.env`, or none, by the `dev` skill's Start.
- ALWAYS: Settle a new or altered database schema before generating or applying a migration: work goes ahead on its own, but a breaking change goes through the owner first.
  An additive change (a new table, a new nullable column, an index) goes ahead after its reviewer's shape review and a dump of the live dashboard's database; anything else is breaking (a drop, a rename, a type change of real rows) and waits for the owner's go through the Inbox.
  The `db-migration` skill's step 0 holds both whole, with the shape to show first.
- ALWAYS: Point local database work at a disposable container of the worktree's own, published on loopback alone: `docker run -d --name playground-<worktree>-db -e POSTGRES_PASSWORD=<pw> -p 127.0.0.1::5432 postgres:alpine`, then `docker port playground-<worktree>-db 5432` for its port.
  Never point it at the live dashboard's database, whose local Postgres holds every real session and transcript, so a migration or a rename applied there breaks the running dashboard; seed fake rows, since real rows never reach a screenshot or a PR.
  The `db-migration` skill's step 3 holds the rest whole: the two exceptions (first run's container and a Vibeground's copy), the worktree's `.env`, the removal with `docker rm -fv`, and the merge lock's Redis container.
- ALWAYS: Keep documentation in sync with every change.
  Whenever code, structure, conventions, or tooling change, update the matching docs in the same change (e.g. `web/next/content/docs/`, `README.md`, the `llms.txt`/`llms-full.txt` context routes, skill docs under `skills/`, and these agent guides `AGENTS.md`/`CLAUDE.md`).
  Docs must never drift.
  See the `doc-sync` skill.
- ALWAYS: When code, a convention, a command, a path, or tooling changes, review the skills in `skills/` that touch it and update them in the same change, so every skill stays accurate and relevant.
  A skill that describes old behavior misleads every agent that loads it, which is worse than no skill.
  If a change makes a skill obsolete, remove it; if it reveals a gap, consider adding one.

## Code

- ALWAYS: Make the smallest change that meets the task's Done when, by YAGNI, so whatever you choose stays light with a small footprint: no speculative option, layer, setting or dependency.
  Before asking for review, ask what can be removed.
- ALWAYS: Use `@/` for imports, if applicable.
  An API file the web's tests import is the exception: it imports relatively (`api/hono/src/plugins/changelog/image-id.ts`), since `@/` resolves to `web/next/src` there.
- ALWAYS: Put every test under the repo-root `tests/` directory, mirroring the path of the file it covers (`api/hono/src/lib/dashboard/account.ts` is tested by `tests/api/hono/src/lib/dashboard/account.test.ts`).
  A package never carries its own `test/` directory or `test` script; read [.agents/testing.md](./.agents/testing.md) before you write or run a test (`bun run test`, `bun run test:file <paths>`, the sandbox, its traps).
- ALWAYS: Put a new build or tooling script in `packages/scripts/src/`, and declare the dependencies it imports on that package.
  It is a real workspace package, so `turbo prune` carries it into the Docker build without an extra COPY.
- ALWAYS: TypeScript under Bun for every script and test; the allowlist in `tests/python-allowlist.test.ts` holds the Python files still waiting for their port, and a new one fails the test.
- ALWAYS: Prefer a Bun-native API when the file runs under Bun and one exists (`Bun.file`, `Bun.write`, `Bun.spawn`); otherwise use a Node built-in with the `node:` protocol prefix (`import { join } from "node:path"`, `require("node:fs")`), never the bare specifier.
  Code that runs under Node anywhere stays on `node:`; the `runtime-apis` skill's table names where.
- ALWAYS: Keep enumerable lists alphabetical (A→Z), union/enum members, env-var schemas and their `runtimeEnv`/`turbo.json` mirrors, and the docs that list them, so the code and its docs stay in the same order.
  Use a meaningful order (flow, priority, required-then-optional) only where alphabetical would obscure intent.
  An API response schema with one key it is about leads with that key, then sorts the rest A→Z (`users`, then `hasNextPage`, `page`, `perPage`, `total`), so the subject sits in one place on every endpoint; a row's own fields are plain A→Z, `id` included.
- ALWAYS: Version every root `catalog` entry with a caret range (`^1.2.3`), never an exact pin or a tilde.
  `packages/scripts/src/deps-manager.ts` rewrites them on `postinstall`, with no opt-out ([docs/dependencies.md](./docs/dependencies.md)).
- Do not comment unnecessarily.
  Only comment if it is absolutely necessary.
- Keep comments on a single line; do not split one across multiple `//` lines or use multi-line `/* */` blocks.
- NEVER: Use em-dashes (the long dash, U+2014) in code, comments, docs, or copy.
  Regular hyphens are fine; for a pause or aside, use a comma, colon, or period.

## UI

- ALWAYS: Follow the `design` skill for UI, styling, and design decisions (it holds the canonical conventions).
  Update it in the same change when a convention changes.
- ALWAYS: For any frontend or UI change, verify it in a real browser with agent-browser before opening or updating a PR; drive the actual page or flow, do not rely on type-check and lint alone.
  Run the end-to-end flow when the change spans it or when asked.
  Capture screenshots and videos only on a fixture stack (its `/api/health` reads `"dashboard":"fixture"`; see the dashboard section below): full-page shots before and after (`bun run verify screenshots --label before|after`) and a video of the flow before and after at the same viewport,
  and attach them to the PR with `gh pr comment --attach`, each shot in the PR's table cropped to the changed region, the same crop on both sides (the `pr` skill's Evidence).
  See the `ui-verify` skill.

## Commits

- Make atomic commits in the Conventional Commits format.
  See the `gh-commit` skill.
- ALWAYS: Write repo text (docs, skills, rules, ADRs, comments, tests, commits, PR bodies, issues) that names no person and quotes no one, since the factory may be shared with colleagues.
  State each rule and its reason in neutral words, and write "the owner" where a person is needed.
  An override travels verbatim only between sessions, in `SendMessage`, and a public author's credit (a `CREDITS.md`) stays.
  A name that is data (a ticket's assignee, a routing owner, a fixture, a config default) stays, and no text, a commit, PR or ticket included, quotes anyone's judgement of a colleague's or a team's work.
  `bun run trace-count` counts each owner name and dated quote as `ownerName`, and fails when that count rises past its floor in `counts.json`.
- NEVER: Include "Co-authored-by" in commit messages.

## Working notes

- Write an audit report (any kind) as a `doc` item in your login's scope: `playground ext put <login> doc audit-YYYY-MM-DD-<topic> <file> --reason "<why>"`.
  Audits are transient working docs: once its findings are fully addressed (shipped or consciously won't-fixed), put a last revision that says so.
- Track planned, in-progress, and parked work as `doc plan-<slug>` items the same way, one per item, not in dated audits or scattered across issues; issues are the inbox, folded in and closed once captured.
- `playground ext search <words>` finds an audit or a plan.

## Compact Instructions

Write a compaction's summary as a handoff to the session that carries on under your name: what is done, what was decided and why, the constraints you work under, the next steps, and the newest ask from up the chain quoted whole.

- A worker, reviewer, tester, runner or probe keeps its PR number, branch and head sha, its brief's path, the review round and score, every open finding, the files it changed with the commands that test them, and its ETA.
- A manager (the dispatcher, a lead, the planner, the optimizer) keeps every live thread with its PR or Inbox id, each of the owner's open asks quoted word for word, what each session under it is on, and every promised follow-up with its time.

## Logging in (agents)

Sign in as `LocalAgent` by the `dev` skill's Agent login, which holds the curl: local-only (`NODE_ENV=local`), gated on `AGENT_SIGNIN_ENABLED=true` in `.env`, which is off by default, and a trusted `Origin` header.
It is off while `PLAYGROUND_TUNNEL_HOST` is set.
On a worktree's stack the dashboard then shows the fixture's made-up sessions under its Test data badge, never the live ones (the dashboard section's source rule).

## Skills

ZeroStarter's skills live in `skills/zerostarter`, which `.agents/skills` (the path ZeroStarter's CLI syncs through), `.claude/skills` and `.github/skills` link to, so every agent tool reads the same files.
Before you run a ZeroStarter sync, read [scripts/README.md](./scripts/README.md#a-zerostarter-sync): it overlays files this repo keeps its own.
[skills/zerostarter/README.md](./skills/zerostarter/README.md) lists each skill, generated from its description by `skills-manager`: **custom** skills are maintained in this repo; **vendored** skills are copied verbatim from an upstream project (re-vendor to update, do not hand-edit).

## Playground

This repo is also Playground, whose own skills live in `extensions/core/skills/` (`skills/playground/` is an index alone); ZeroStarter's rules above govern it too, and this section adds its own.
The repo is public: write every file in it by the Commits section's people rule, naming no person, handle or internal repo, as `no-public-leak` (below) holds its pull requests, issues and comments to.

- Read [extensions/core/README.md](./extensions/core/README.md)'s head before you add, rename or change a skill, since its README entries and docs page re-sync in the same change, and [.agents/skill-trial.md](./.agents/skill-trial.md) before you try one headless before it merges.
- Invocation rules are in [.agents/invocation.md](./.agents/invocation.md), shared vocabulary is in [GLOSSARY.md](./GLOSSARY.md), and a decision with a lasting reason gets an ADR in `.agents/adr/NNNN-title.md`.
- A change to a contract or content takes the next version beside the old one, the latest is used and a pin is explicit ([ADR 0015](./.agents/adr/0015-versions-the-old-one-stays-the-latest-is-used.md)).
- ALWAYS: Call the Skill tool with "writing-for-agents" before you write or edit any agent-facing doc, a docs page, a handoff and a brief included, and follow it ([the writing rule](./extensions/core/rules/writing.md) lists them all).
- ALWAYS: Land everything you learn in this repo, as a PR or a line to your lead, so every session works better from what one learned ([the memory rule](./extensions/core/rules/memory.md), Claude Code's auto-memory included).
- ALWAYS: Track Playground's work as GitHub issues on the repo `factory.repo` names, so every item carries a number: an item's ID is `PG-<issue number>`, its branch `PG-<n>-<slug>`, its PR scope `(PG-<n>)`, and the issue stays open until the PR that says `Closes #<n>` merges.
  The repo tracks the factory's own work alone, since an org's work goes in that org's extension repo and a person's in their login extension ([ADR 0016](./.agents/adr/0016-playground-is-generic-with-a-small-core.md)).
  Read [.agents/issues.md](./.agents/issues.md) before you file one, research included, name its branch or close it by hand, which cites the evidence for each Done when item; no issue holds customer data, production numbers or secrets.
- ALWAYS: Keep app copy generic, so anyone can run the app: the app speaks to the signed-in owner as you and names no person, and an org-specific value (a GitHub org, a Linear team, a Slack channel, the dispatcher's name, a path) comes from config with a sensible default, while the skills stay the owner's own.
- A new worktree takes a full `bun install` through run-slot, worktrees are removed one at a time, and one review worktree is kept across a PR's rounds ([scripts/README.md](./scripts/README.md#a-worktrees-node_modules), the cold-cache clone included).
- Every worktree of a checkout shares one `git stash` list, so a pop can take another worker's entry: set work aside with a commit, and take a before-shot from a separate worktree on `origin/canary`.
- Commit before a red-first swap, a chain stopping if it fails (`git commit ... || exit 1`), and restore with `git checkout HEAD -- <file>` ([.agents/testing.md](./.agents/testing.md#traps)); squash by the `gh-commit` skill's Notes.
- When the owner asks to see a draft, a tree or a restructure, show it in chat and change no file until told to apply it.
- Run inscope as `npx -y inscope@0.18.0 <command>`; it is not on `PATH`.
- Format with `bun run format` (oxfmt, `.oxfmtrc.jsonc`), not prettier, whose semicolons and 80-column wraps survive an oxfmt pass.
- Re-run `scripts/link-skills.sh`, which installs the home skill set and links the factory's files into the main checkout, after adding, renaming or removing a skill ([scripts/README.md](./scripts/README.md#link-skillssh-and-rerere)).
- The main checkout stays clean, since every installed skill follows it, and a worktree runs its own `bun install` before it commits, pushes or merges: a git hook that stops on `error: Script not found "node_modules/.bin/lefthook"` needs it ([scripts/README.md](./scripts/README.md#shared-git-hooks-and-the-turbo-cache)).
- Run `bun run test:skills` yourself before pushing a command that starts a database or stops a process, since pre-push runs it only when a push changes a file on its glob ([scripts/README.md](./scripts/README.md#bun-run-testskills)).
- The em-dash rule above has one exception: an output format the user specified, such as linear's table, where `—` marks an empty cell.
- ALWAYS: In every comment and review body on a repo whose owner `release-owners.json` lists, write "ship" or "publish step" where "release" (any case) would go, and "latest version" for a package's newest version, since an owner comment holding the word publishes to npm;
  `no-release-comment` refuses one, and a PR body there whose first non-empty line is not `## TL;DR` ([scripts/hooks/README.md](./scripts/hooks/README.md#no-release-comment)).
- ALWAYS: File a new Linear ticket only after the owner's yes, posted as one Inbox `ticket` decision, and keep Playground's own work out of Linear; `no-linear-ticket` refuses a title no approval names ([scripts/hooks/README.md](./scripts/hooks/README.md#no-linear-ticket)).
- ALWAYS: Keep Playground out of every ticket, PR, commit, branch, comment, chat message or DM of an org it works for, and every file in an org's repo; `no-playground-leak` refuses a write that holds a Playground term, and an unsigned post in the factory's channel ([scripts/hooks/README.md](./scripts/hooks/README.md#no-playground-leak)).
- ALWAYS: Send every link in a Slack post as a link chip in its full shape, which `no-bare-slack-link`'s refusal gives ([scripts/hooks/README.md](./scripts/hooks/README.md#no-bare-slack-link)).
- ALWAYS: Feed a row of `tests/scripts/hooks/fixtures/refused-forms/` to a guard only as `check()` input, whatever HOME or folder is set, since each row is a command that does what it says and can name a path outside HOME.
- A factory session starts another only through `scripts/spawn.sh`: read [scripts/README.md](./scripts/README.md#spawnsh) before you change it or when it refuses a start you did not expect; `no-raw-spawn` refuses a raw cmux call, and a herdr call past a read or a scratch world of the session's own.
- The herdr servers belong to one ops job, `bun run ops:herdr`: read [scripts/README.md](./scripts/README.md#the-herdr-servers) before you change that job or its `pin.json`.
- The factory's hooks: read a hook's section of [scripts/hooks/README.md](./scripts/hooks/README.md) before you change it, its tests or its registration, and when it refuses a call you did not expect.
  Beside the five named above, they are `after-compact`, `after-resume`, `guards`, `no-chat-question`, `no-desktop-owner-app`, `no-env-dump`, `no-extension-repo-write`, `no-extensions-write`, `no-false-green`, `no-glm-heavy-path`, `no-headed-browser`, `no-headless-login`, `no-hidden-program`, `no-kill-by-name`, `no-live-sign-in`, `no-mac-web-build`, `no-main-checkout`, `no-off-palette-label`,
  `no-ours-merge`, `no-outside-pr-code`, `no-prompt-stop`, `no-protected-push`, `no-public-leak`, `no-raw-delete`, `no-raw-vercel`, `no-raw-wa`, `no-roster-write`, `no-sleep-poll`, `no-stash`, `no-unslotted-run`, `rules`, `session-state` and `writing-first`.

### The factory

- ALWAYS: Load [playbook](./extensions/core/skills/playbook/SKILL.md) when you are a factory session (the dispatcher, a manager, a worker, a checker, a runner or a probe), or before you spawn, brief, rename or end one: its roles, chain, lifecycle, sweep and standing rules bind every session in the factory.
- ALWAYS: Signal only processes you started; never select pids by name, pattern or port, which also match the live dashboard, the proxy every worktree routes through and every worker's stack.
  Stop a background task with `TaskStop`, a dev stack whose starting session has gone with `bun run dev:stop`, and a child you spawned through its own pid or process group; every brief you write carries this rule ([the signal rule](./extensions/core/rules/signal.md)).

### The dashboard app

The app in `api/hono` and `web/next` is Playground's dashboard: a local-only board of the Claude Code sessions Playground started (its herdr servers' and the one it hosts), reached at `/dashboard`.
Each topic below names when to read its file under `.agents/dashboard/`, which holds each ALWAYS line's rule whole, with its reasons: a change to a rule edits that file, and its line here when the meaning changes.

- Stack: read `.agents/dashboard/stack.md` before you change how `bun run dev` starts, which machine a stack reads, the fixture, the dashboard's data folder, the organisation's config (`packages/config/src/org.ts`), the hosted build or the `claude_*` tables.
  - ALWAYS: Start it (`bun run dev`) as a process of a herdr pane, or as a background task of an agent session in one, never detached with `( … &)` or `nohup`.
  - ALWAYS: Serve first run's setup with none of the app's database or auth code loaded: with `POSTGRES_URL` empty, `api/hono/src/main.ts` serves `firstRun()`'s setup, checks, fix and health routes alone until Start a local container finishes.
  - ALWAYS: A person's stack reads their own machine, while factory, test and `PLAYGROUND_FIXTURE` stacks read the fixture, the live dashboard's checkout reads the live machine and a hosted build reads none, as `dashboardSource()` in `api/hono/src/lib/dashboard/fixture.ts` decides.
  - ALWAYS: Keep it on loopback: the API, `next dev` and the live dashboard's built next server bind 127.0.0.1, and the dashboard is never deployed, but for the hosted build, which mounts only sign-in, health and Yard's routes.
  - ALWAYS: Keep the hosted build to its allowlist: `api/hono/src/index.ts` imports `hosted.ts` under `PLAYGROUND_HOSTED=1` and `local.ts` otherwise, and fails closed.
  - ALWAYS: Carry only the GETs on `RELAY_GETS` and the POSTs on `RELAY_WRITES` the paired key signs through the relay, and `BOT_GETS` alone for a bot on `yard.logReaders` (`api/hono/src/lib/relay/protocol.ts`).
  - ALWAYS: Stop `bun run dev` before running `bun run build`, `bun run check-types` or `bun run test`, or committing, in the same worktree.
  - ALWAYS: Keep the dashboard on the owner rung: every route and the WebSocket pass `requireConsoleRole("owner")`, but first run's setup routes, which serve before any user exists, and, under `PLAYGROUND_HOSTED=1`, Yard's, which take the `member` rung or the one their route names.
  - ALWAYS: Keep the `claude_*` tables (`packages/db/src/schema/claude.ts`: each stored session's transcript, line by line, Playground's own alone unless the stack opts in) in the dashboard's local Postgres on 127.0.0.1, never a shared database.
  - ALWAYS: Read an organisation's own values from `packages/config/src/org.ts`, and every file the dashboard keeps outside the database from its data folder, `dataDir()`.
- Herdr: read `.agents/dashboard/herdr.md` before you change a herdr call, how a session counts as live, how often the board refreshes or the System panel's commands.
  - ALWAYS: Route every herdr call through `api/hono/src/lib/dashboard/herdr.ts`, the terminal the dashboard reads every session from.
  - ALWAYS: Count a session record as live only through `liveRecords()`, which `listLive` applies to herdr's records before any read.
  - ALWAYS: Run the System panel's commands only through `api/hono/src/lib/system/probe.ts`, whose `COMMANDS` holds each one's fixed argv.
- Messages: read `.agents/dashboard/messages.md` before you change how a message, a file or an answer reaches a session, the composer, the session the dashboard hosts on the Agent SDK, how a transcript renders, or the outbox and the stream's scroll.
  - ALWAYS: Send anything to a session through `deliver()` in `api/hono/src/lib/dashboard/deliver.ts`, and only for the owner's own acts, since its text reads as his (ADR 0020 aside).
  - ALWAYS: Send a herdr session (herdr.md) the message as one `agent.prompt` through `prompt()` in herdr.ts, from `deliver()` alone (ADR 0020 aside).
  - ALWAYS: Reach the session the dashboard hosts on the Claude Agent SDK only through `api/hono/src/lib/dashboard/sdk.ts`.
  - ALWAYS: Keep a message's files in the owner-only attachments folder, never in a database.
  - ALWAYS: Render text from a session's transcript through `TranscriptMarkdown`, or give your own Streamdown its `TRANSCRIPT_COMPONENTS` and `transcriptUrlTransform`.
  - ALWAYS: Send a message from the web through the dashboard's outbox (`useDashboard().outbox`), not `sendMessage` alone.
- Writes: read `.agents/dashboard/writes.md` before you change a dashboard write or a `bun run verify` check, and before you add, move or remove a dashboard page, a sidebar group or an owner-rung API route.
  - ALWAYS: Guard every dashboard write with `requireTrustedOrigin` and `requireLoopback` (`api/hono/src/middlewares/dashboard.ts`) before the session is read, then the owner rung; first run's writes, with no session yet, take `requireThisMachine` in place of the rung, and the hosted build's Yard writes the guards writes.md names.
  - ALWAYS: While a tunnel is set (`PLAYGROUND_TUNNEL_HOST`), trust its origin alone beside this machine's, and sign the owner in by a one-time link alone, never by the passwordless or the agent route.
  - ALWAYS: Test a dashboard write on a fixture stack, and reach a real session only from a live-reads stack, against a throwaway probe.
  - ALWAYS: Verify dashboard work with `bun run verify` (`--help` lists its checks) rather than a script of your own.
  - ALWAYS: Keep the dashboard map current.
    `packages/scripts/src/verify/dashboard-map.json` changes in the same PR as a dashboard page, a sidebar group or an owner-rung API route.
- Sidebar: read `.agents/dashboard/sidebar.md` before you change the sidebar's rows, groups or lights, the Scripts group, the managers' order, its header's icons, the tab's favicon dot or the user menu.
- Asks: read `.agents/dashboard/asks.md` before you change the Inbox or the aside window's tab squares, and before you run `playground ask` or `bun run thread`.
- Apps: read `.agents/dashboard/apps.md` before you change an app under `/dashboard/apps`: Changelog and WhatsApp, or the parked Plan, Previews and Usage.
- Dashboard: read `.agents/dashboard/dashboard.md` before you change `/dashboard`'s chat, an agent's view with its Pages tab, the System or Settings page, or `GET /api/v1/agents` and `GET /api/v1/system`.
- Roster: read `.agents/dashboard/roster.md` before you change the roster's shape or its reader, `api/hono/src/lib/dashboard/roster.ts`.
- Ingest: read `.agents/dashboard/ingest.md` before you change `bun run ingest`, and before you start or restart its follower.
- Live: read `.agents/dashboard/live.md` before you change how the live dashboard rolls to a new head.
- Sessions: read `.agents/dashboard/sessions.md` before you change the Sessions pages.

### Shipping a Playground PR

The owner reviews no Playground PR but a visible web change, which also needs the owner's yes (pr-merge's `preview` gate): the review loop is the gate ([ADR 0004](./.agents/adr/0004-an-independent-reviewer-is-the-gate.md)), inside ZeroStarter's flow.

1. Make the change on a branch from `origin/canary` in `.claude/worktrees/`, with a test or a red-first check when behaviour changes, and open it as a draft into `canary` whose body paraphrases its ask.
   Read [.agents/shipping.md](./.agents/shipping.md) before you write its body and again before the review's round 1.
2. Have a reviewer session other than its author, in its own scratch clone, its brief carrying the signal rule above, score it out of 5 through the [code-review-loop](./extensions/core/skills/code-review-loop/SKILL.md) skill, and fix what it finds, until it scores 5/5 on the latest head with every check and each PASS pr:merge asks green there and only nits left.
3. Mark it ready at 5/5 with `bun run pr:ready <n>`, which refuses while a review thread is open, and merge it with `bun run pr:merge <n>`, bare and unpiped, the way a Playground PR reaches `canary`; read [packages/scripts/src/pr-merge/README.md](./packages/scripts/src/pr-merge/README.md) before a merge or gate ruling.
4. `main`, which the main checkout and so every installed skill follows, moves only through the `release` skill, run by Ops on the owner's standing go-ahead ([the release rule](./extensions/core/rules/release.md)); say what landed.

### Standalone

Playground stands on its own: every skill runs only Playground's own scripts, and its rules come from the owner, from ZeroStarter, and from the repos the skills work in.
Other teams' agent setups, their skills, scripts and agents included, are not a source to read, copy or port from.
The upstream skills core keeps are the one exception: they change only through `bun run vendor:upstream` ([ADR 0014](./.agents/adr/0014-upstream-skills-are-vendored-byte-for-byte.md)), and our skills and briefs call them through the Skill tool, never forking one but `pr`, and add only Playground's own layer ([ADR 0009](./.agents/adr/0009-learnings-live-in-the-repo.md)).
