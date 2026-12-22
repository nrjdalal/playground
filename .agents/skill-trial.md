# Trying a skill headless

To try a skill headless before it merges, run `claude -p` in the shape `no-headless-login`'s reason gives, from the folder whose project settings load the shared MCP servers (Linear, GitHub, Slack), with `< /dev/null`, pointed at the branch's `SKILL.md` rather than linking the branch into `~/.claude/skills`.
Read the token as that shape does, into a variable on its own step with `[ -n "$tk" ] || exit 1` after it: the item sits under the service `usage.keychainService` names and the account's full label, and a lookup that misses prints nothing, so without the check the run goes on and bills this machine's own login.
On Linux a session already on that login needs no token.
`DISABLE_TELEMETRY` in the user's settings also stops Claude Code fetching its feature flags, so a trial of a flag-gated feature (channels, Remote Control, some design-sync and plugin sync) runs on a config folder of its own without it.
A trial reads the file only, so the skill's frontmatter (`context: fork`, its `disallowed-tools`) and hooks do not apply: pass `--disallowedTools` with the skill's whole `disallowed-tools` list plus `SendMessage`, each entry its own argument (entries such as `Bash(git -C:*)` hold spaces, so a word-split list fails with `unknown option`; build the argument list in a script),
and the prompt before `--disallowedTools`, which takes every argument after it as a tool.
Every headless trial, an A/B run included, runs with `SendMessage` and every posting tool it could reach (an MCP write tool, a `gh` command that comments, reviews or edits) in `--disallowedTools`, so a trial never reaches a live session or a live thread;
a `parity replay` (below) reaches neither, since its MCP servers are stubs, its `gh` is a shim and `dontAsk` refuses `SendMessage`, which no replay allows.
A trial covers the skill's reads and judgement: every write, nested skill and the keep-going loop are refused or absent.
To compare what a skill does before and after a change, run `bun run parity replay` instead (`web/next/content/docs/parity.mdx`, Replays): it runs on `dontAsk` with the skill's reads allowed and no `--disallowedTools`, so a refused write shows as a denial.
