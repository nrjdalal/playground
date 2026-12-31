#!/usr/bin/env bash
set -euo pipefail

# Spawns a factory session in herdr, the one way a factory session starts one
# (the no-raw-spawn hook refuses the rest). A capacity gate refuses, failing
# closed, unless its gates pass in order, the first failure naming its gate and
# its reading, each pass and refusal one JSON line in ~/.playground/ops/capacity.jsonl;
# playbook's SPAWN.md, Capacity gate, holds each gate and its rule (gate_capacity below).
# It also refuses a name a live session holds, since Claude Code would start the
# new one under a generated name, and every mode but close and read from a copy
# of itself that differs from the main checkout's. Every launch is in bypass
# mode, and drops inscope's own CLAUDE_CONFIG_DIR where inscope exports one.
#
#   spawn.sh worker    <name> <brief> --title "<t>"    its own workspace, this checkout or --in's folder; reports to the manager that ran the start (a builder, ops, planner or orchestrator session, CLAUDE_PID's), else the builder (roster.ts who builder), or to --reports-to's session
#   spawn.sh runner    <name> <brief>                  its own workspace, this checkout; reports to ops (roster.ts who ops)
#   spawn.sh column    <reviewer|tester|probe|lead|dispatcher> <name> <reports-to> <pane> <brief>
#                      a column right of a herdr pane id (w1:p2), its spawner's own being $HERDR_PANE_ID
#   spawn.sh column    <manager> <pane> <brief>        a manager's column names it once: a lead (sessions.names' builder, ops or planner, an <id>-builder, -ops or -planner, or a name the roster kinds) reports to the first dispatcher, and the first dispatcher (sessions.names' dispatcher or an <id>-dispatcher) is briefed by the session running spawn.sh
#   spawn.sh probe     <name> <reports-to> <brief>     in herdr alone: its own workspace, this checkout, for a server with no pane to split beside
#   spawn.sh manager   <dispatcher|second dispatcher|optimizer|builder|ops|planner|orchestrator> <brief>   its own workspace in the main checkout's .claude/worktrees/leads: the first dispatcher (sessions.names' dispatcher), which works with the owner and reports to no session; the second dispatcher (Inbox #i520), sessions.names' dispatcher with -2 or an <id>-dispatcher it records as slot=2, on --backend glm, --backend local or --account <a second account>; the optimizer (optimizer, an <id>-optimizer, or a session the roster gives the optimizer kind) and the builder, ops and planner (playground <manager> starts each), leads; these report to the first dispatcher; an orchestrator, a session whose roster row holds a manager kind of kinds.ts (ROSTER_ROLE_OF_KIND) and reportsTo, set first with roster.ts set <name> kind=<kind> reportsTo=<session>, a lead reporting to that session
#   spawn.sh resume    <name> <dir> [session-id]        reopens a closed session: in herdr in the pane herdr kept under its label while that pane holds no agent, else in a workspace of its own; with no session id, the one its resume record holds, else that of the one transcript naming it in <dir>'s project folder, refusing when neither gives one; a <dir> in the Desktop folder resumes in the same tree under the code root, its transcript copied there when it has a session id; with no code root it resumes in the Desktop folder itself
#   spawn.sh restore                                    resumes every herdr session whose resume record (~/.playground/resume) names it on the server PLAYGROUND_HERDR_SESSION names (playground by default) and whose roster row is not done, ended, parked or paused, read again once its resume finds the session gone so a session closed mid-run stays down, each through `spawn.sh resume` and its gate with the --account its start was given (none for an account usage.accounts no longer lists while it lists a Claude row, so the resume picks a held login), the --model it started with (a reviewer or tester takes models.checker), for a reviewer or tester --pr with the PRs its roster row serves, else the --pr its record names, and an --effort other than high; a live one is skipped, each record it passes over and each resume that fails is named with its reason, and one restore runs at a time; the first dispatcher's record runs first, then every other manager's, then the rest, a resume a gate's falling reading or focus holds prints as waiting (restore_waits), and a restore whose only misses wait exits 0, since a later restore brings them back
#   spawn.sh close     <name> [session-id]              closes the herdr pane spawn.sh opened for <name>, by the label it set, on the server its resume record names; a session whose start stopped before its runtime pin closes too while its record stands and one pane carries its label, the pin written first; it refuses any other pane and your own, and ends its roster row just before the pane closes, putting its status back when herdr refuses the close, but leaves a parked row parked with its hold; with a session id, it closes the one labelled pane whose claude runs that session, so one of two panes under the name closes, the row and its close time left to the other while it stands
#   spawn.sh read      <name> [session-id]              prints the last 200 lines of the herdr pane spawn.sh opened for <name>, found as close finds it, on the server its resume record names, playground-probes included, and writes nothing
#   --size <small|medium|big>  with any mode but restore, close or read, anywhere among its words: the item's size the load gate counts, in place of small for a reviewer or tester and the one ops/run-slot.sh size reads from the roster and plan.json for the rest
#   --check            with any mode but restore, close or read, anywhere among its words: run every check and gate but the live-name one, print "ok: <name> can start" and start or close nothing
#   --priority         with any mode but restore, close or read, anywhere among its words: the start passes the gates playbook's SPAWN.md, Capacity gate, names for a priority start, its roster row marked priority=1 so it counts against no later start, while a priority file stands in the data folder (priority.json, an urgent window, an org's own priority-<name>.json, its own urgent window, a session's own window that playground priority on opens, for that session's own start and its reviewer's and tester's alone, which take it with no flag too (CHECKS_FOR), though focus still holds theirs, until off or the lapse moves it aside as .lifted-<ts>, or priority-start.json, a job's own starts), and focus's refusal while any does; it is refused while none does, and a priority*.json that is no JSON object passes none.
#   --sandbox          with worker, probe or a reviewer's or probe's column alone, anywhere among its words: the session runs its shell commands in the closed sandbox, a probe's sandbox that also closes loopback, Keychain reads and the data folder's secret files, holds outbound hosts to the ones a worker's loop needs, and a worker or reviewer with no --in starts in a detached worktree made for it (review-<n> for this checkout's PR n, else <name>), whose folder, git entry and the main checkout's FETCH_HEAD, objects, refs and logs it writes, canary's, main's and live.branch's refs left shut; its roster row records sandbox=on, which a resume keeps and a start without it clears
#   --reads-only       with worker alone, anywhere among its words: the worker only reads (research, a fetch, an investigation) and runs nothing through run-slot, which its brief bars, so its start passes the slots gate and the open pull requests cap while the other gates still hold it (playbook's SPAWN.md, Capacity gate)
#   --remote-control <name>  with probe alone, anywhere among its words: the probe's claude starts with Claude Code's --remote-control <name>, a name of lowercase words joined by hyphens; it warns on a start that runs on a token (an --account one, or an --ssh one whose machine holds no ~/.claude/.credentials.json), where Remote Control forms no link; restore leaves a probe started with it down
#   --ssh <user@host> --key <file>  with probe or worker, anywhere among its words, each needing the other: the probe's claude runs on that machine under ssh -tt from its pane here, a plain user@host and an absolute path to a readable key file, both checked before any pane opens; the pane first copies the launch's settings file, skill plugin and brief into one new folder on that machine, the probe's temp folder, which the remote claude reads them from, and the other machine's own shell runs the launch with its own $HOME/.bun/bin put on PATH and reads an --account token from its own store; the load and memory gates read that machine through the System view's peer read, the other gates this one, and the roster row and spawn.sh close stay as a probe's, and restore leaves it down; an exclusive cpu lease on that machine in the lease table refuses either start, naming its holder (PG-4075);
#                      with worker, the start runs on that machine through its own spawn.sh, at this main checkout's path, its brief copied into its data folder under the same name, the same words less --ssh and --key plus --reports-to: its gate, run-slot, herdr, --in and login are the peer's, a peer refusal stops the start, this machine's roster row names machine=<user@host>, ~/.playground/peers/<name> keeps the handle, and close and read of the name run the peer's own over ssh
#   --force            with resume alone, anywhere among its words: brings back a session whose roster row reads done, or ended with an endReason (an auto-end's), which a resume refuses without it, naming the reason; a row a plain close ended carries none, so a close then a resume needs no --force
#   --brief <file>     with resume alone, anywhere among its words: the resumed session's first prompt has it read ~/.playground/<file>; without it, a resume's first prompt has it act on the after-resume hook's instruction
#   --account <email>  with any mode but restore, close or read, anywhere among its words, refused while usage.accounts lists a Claude row and not this one, but this machine's own login, and on a worker's, reviewer's or tester's Claude start while usage.accounts lists a Claude row, which the refusal lists in order, and no ops/session-resume/sides.json under 10 minutes old names the workers' side, which a start with no --account takes first but for a usage.pinnedKinds kind: the session logs in as that Claude account, its token read from the Keychain (the service usage.keychainService names) by the new pane's own shell, which stops on an empty one before claude runs; this machine's own login starts on its config with no token, past the account split, its usage judged as a bare start's; with --backend glm it takes a GLM row's label instead
#   --backend glm      with any mode but restore, close, read, a reviewer's, a tester's or a manager's but the second dispatcher's (a manager plans and routes, so every MANAGER_KINDS kind runs on Claude: the glm rule), outside a checkout of an org ext.links guards and on a brief naming no word of the glm-refused-sources list, anywhere among its words: the session runs on Z.ai's GLM (models.glm, glm-5.3-flash by default) through Claude Code, its key read from the Keychain (the service models.glmKeychainService names, the account its usage.accounts row's label names: --account's, else the first GLM row's) by the new pane's own shell, which stops on an empty one before claude runs
#   --backend local    the places glm takes but a researcher's, and with no --account, --model or --ssh: the session runs on this machine's local model (K) through Claude Code, at http://127.0.0.1:8000, or on 8001 when its models/state.json names a server there alone, or with --server <port> on the peer's through ops-model-tunnel's loopback port (local-cap.ts's TUNNEL_PORTS), which falls back to this machine's own model while an eval night's exclusive model lease holds the peer (a resume keeping its pin), under the served name local with a placeholder token, in the window its server card declares (max_model_len less 8192, else 120000), its --effort set as thinking and named on the launch line, since the model's chat template reads no effort: low turns thinking off, medium caps it at 8192 tokens, and high, xhigh and max leave it uncapped; refused while that port lists no served name local, and while this machine's maxSessions local sessions are live (models/state.json, else 6)
#   --backend claude   the same places: the session runs on Claude (the default; named to set its pin on a fresh start)
#   --harness codex    with the first dispatcher's manager start or its resume alone, on a scratch data folder (PLAYGROUND_DATA_DIR naming one) until phase 3 lifts that, and no --backend, --account, --model or --effort: the session runs in Codex (the codex on PATH), its CODEX_HOME the data folder's codex/, whose config.toml, hooks.json (the factory's guards and the beat) and app-server-daemon/settings.json each launch writes; its hooks always run trusted (--dangerously-bypass-hook-trust), and it fails closed: a session whose SessionStart hook writes no beat within 60 seconds has its pane closed and the start refused, with no new pin, record or roster row (a resume keeps its earlier ones), and a pane herdr will not close is named for you to close; a Codex start also stops when PowerShell is installed (a pwsh or powershell on PATH, or /usr/local/bin/pwsh), which the beat names. The beat names its thread, which takes the session's name through codex app-server's thread/name/set.
#   --harness claude-code  the default: the session runs in Claude Code.
#     The harness and backend are recorded at the start in ~/.playground/backends/<name> (claude-code glm, claude-code local, codex openai), and carried on its resume, which also reads a pin of the backend alone: a resume takes no --backend or --harness while a pin stands, and refuses with no pin and none given, or with a pin that reads as none of those.
#   --model <id>       with any mode but restore, close or read, anywhere among its words: the Claude model, one of models.claude (claude-opus-5-6, claude-opus-5-5, claude-fable-5-2, claude-fable-5-1, claude-sonnet-5-6, claude-sonnet-5-5 and claude-haiku-5-5 by default), else the one a worker brief's Class: line names, else models.default (claude-opus-5-6); never on GLM or the local model, which map every model themselves, and a reviewer or a tester runs on models.checker (claude-opus-5-6) alone, so restore leaves its record's --model out. A resume whose own record names a model models.claude no longer lists runs on models.default and prints one line naming both. No backend pin records it: a resume by hand takes it afresh, so one with no --model runs on models.default.
#   --effort <level>   with any mode but restore, close or read, anywhere among its words: the session's effort, one of low, medium, high, xhigh or max, by default the one a worker brief's Class: line gives, else high; the resume record keeps one other than high, a local session's none, so a restore runs at the same effort and a local session at high, and a resume with none runs at high.
#   --autocompact <size>  with a worker's, a reviewer's or a tester's start or resume alone, anywhere among its words, and not on a local model: Claude Code's own --autocompact, the tokens this one session's context fills to before it compacts, 100k or more (200k or 200000), in place of context.window; no record keeps it, so a restore or a resume without it runs in context.window
#   --title "<title>"  with worker or a reviewer's or tester's column, anywhere among its words: the plain title the sidebar reads the session by, up to 40 characters; a worker needs one, and a checker with none takes "Review: " or "Test: " before its worker's roster title
#   --pr <url>[,<url>]  with resume or a reviewer's or tester's column, anywhere among its words: the PRs the checker serves, each by its URL or its number alone, with an issue's URL beside a pull request for a PR not yet opened, or an extension item it scores as <scope>/<kind>/<key>; a reviewer's or tester's start is refused unless it names a pull request or an extension item, and its roster row records it before the pane opens; on an ended roster row it replaces the row's prs, and its pr with the first pull request named; on any other row, a parked one included, or none, it joins them and gives a row with no pr the first pull request named; on repos the gh account owns or github.reviewerRepos lists, the session posts as the reviewer login whose gh config is the data folder's gh-reviewer
#   --reports-to <session>  with worker alone, anywhere among its words: the session it reports to, named in its first prompt in place of the manager that ran the start or the builder
#   --in <dir>         with worker alone, anywhere among its words: the folder the worker runs in, in place of this checkout: an existing folder under the code root (paths.codeRoot) or under ~/<org> for an org ext.links guards, any other refused; a worker without --reads-only is refused in the main checkout, and in any folder under its .claude/worktrees/ with no .env, another repo's clone included, whose refusal names the Playground worktree to start in beside it
#   --memory <dir>     with any mode but restore, close or read, anywhere among its words: the launch runs with Claude Code's auto-memory on, writing to <dir>, an absolute folder: its built settings file, one of its own (factory-settings-...-memory-<name>.json), sets autoMemoryEnabled and autoMemoryDirectory, while every other launch's file stays as it is, for the auto-memory trial; --memory off launches with memory off on the shared file, whatever arm the role or the row would take
#   --runtime herdr    with any mode but restore, close or read, anywhere among its words: the session opens in herdr, on the playground server of ~/.playground/herdr (PLAYGROUND_HERDR_DIR and PLAYGROUND_HERDR_SESSION move it), by the binary its pin.json names alone; a column's anchor is then a herdr pane id (w1:p2, or lettered as wN:p1A), its spawner's own being $HERDR_PANE_ID. The session's name is at most 32 characters, herdr's limit for an agent's name.
#     With no --runtime, every start and resume opens in herdr, whatever terminal its spawner runs in.
#     The runtime is recorded at every start and resume in ~/.playground/runtimes/<name>, a resume rewriting whatever word the pin held.
#
# <name> is lowercase words joined by hyphens that give its kind: a new one from `bun run name <kind>` (<id>-<kind>), an old `<kind>-<words>` one, or a manager's own; the mode gives the kind, and a name that gives none or another is refused, but on a resume.
# <brief> is a file under ~/.playground, a worker's holding one line "Class: opus|sonnet|haiku|local [effort]": opus (models.default) and sonnet at high, haiku at medium, local as --backend local; --model, --effort and --backend win. Every other session runs at high effort unless --effort names another,
# on models.default unless --model names another of models.claude, on models.glm with --backend glm, or on the local model with --backend local. The first dispatcher reports to no one: its <reports-to> is the lead that briefs it.
# Each start lands in the roster.

REPO="$(cd -P "$(dirname "$0")/.." && pwd -P)"
# The main checkout: git's common dir less .git, the same folder from a worktree as from the checkout itself.
MAIN="$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" && MAIN="$(cd -P "$(dirname "$MAIN")" && pwd -P)" || MAIN=$REPO
ROSTER="$REPO/scripts/roster.ts"
# pid $1 and its start, one `<pid> <lstart>` line words single-spaced, or nothing once it has gone: from ps, else from the kernel's process table, since Claude Code's sandbox refuses the setuid ps
started() { echo $(LC_ALL=C TZ=UTC ps -o pid=,lstart= -p "$1" 2>/dev/null || python3 -I "$REPO/scripts/ops/ptable.py" started "$1"); }
# launchd runs a login item (herdr's restore) on /usr/bin:/bin, where bun is not on PATH, so the roster write falls back to bun's own install folder.
BUN=$(command -v bun || echo "$HOME/.bun/bin/bun")
REGISTRY="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions"
# inscope can export a workspace's own CLAUDE_CONFIG_DIR (with INSCOPE_CCD), where a session starts with no login. Where it does, a launch drops both, so it runs from ~/.claude, and the live-name check and roster read there too.
UNSET=
INSCOPE_HOOK="${XDG_CONFIG_HOME:-$HOME/.config}/inscope/inscope.zsh"
if [ -n "${INSCOPE_CCD:-}" ] || { [ -r "$INSCOPE_HOOK" ] && grep -q -e INSCOPE_CCD -e CLAUDE_CONFIG_DIR "$INSCOPE_HOOK"; }; then
  UNSET="-u CLAUDE_CONFIG_DIR -u INSCOPE_CCD "
  REGISTRY="$HOME/.claude/sessions"
fi
# The data folder of the config folder the launch runs from, as dataDir() resolves it, and as a brief or a refusal names it.
DATA=$(cd / && env $UNSET "$BUN" --no-env-file -e "import { dataDir } from '$REPO/packages/env/src/data-dir.ts'; console.log(dataDir())") || { echo "spawn.sh: bun could not resolve the data folder" >&2; exit 1; }
# The roster's manager kinds (kinds.ts' ROSTER_ROLE_OF_KIND), so a kind role_of_kind does not list runs as a lead: an orchestrator. A read that fails leaves the named kinds alone, so an orchestrator is refused rather than guessed.
MANAGER_KINDS=$(cd / && env $UNSET "$BUN" --no-env-file -e "import { ROSTER_ROLE_OF_KIND as r } from '$REPO/packages/config/src/kinds.ts'; console.log(Object.keys(r).filter((k) => r[k] === 'manager').join(' '))" 2>/dev/null) || MANAGER_KINDS=
# PRIORITY_FILE, the first priority*.json in the data folder that passes this start's --priority, exit 1 when none does, PRIORITY_KEPT then naming each that stands and why it passes none: a JSON object with no session key (priority.json, an org's own priority-<name>.json, a job's own start file, priority-start.json) passes any start, a session's own window, from playground priority on, passes only the start it names as run-slot.sh window reads it and that session's reviewer's and tester's (CHECKS_FOR), taken last, so a file that passes focus wins over it, and a file that is no JSON object passes none, since a window cut short mid-write reads as one.
priority_file() {
  local f kind s checker=
  PRIORITY_FILE= PRIORITY_KEPT=
  for f in "$DATA"/priority*.json; do
    [ -f "$f" ] || continue
    kind=$(python3 -I -c 'import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    d = None
print("window" if isinstance(d, dict) and "session" in d else "shared" if isinstance(d, dict) else "bad")' "$f" 2>/dev/null)
    case $kind in
      shared) PRIORITY_FILE=$f; return 0 ;;
      window)
        s=$(bash "$REPO/scripts/ops/run-slot.sh" window "$f" 2>/dev/null) || s=
        [ -n "$s" ] && [ "$s" = "$NAME" ] && { PRIORITY_FILE=$f; return 0; }
        [ -n "$s" ] && [ "$s" = "$CHECKS_FOR" ] && { checker=$f; continue; }
        if [ -n "$s" ]; then PRIORITY_KEPT+="${PRIORITY_KEPT:+, }${f##*/} is $s's own window"
        else PRIORITY_KEPT+="${PRIORITY_KEPT:+, }${f##*/} names a session but is no window in playground priority on's shape"; fi
        ;;
      *) PRIORITY_KEPT+="${PRIORITY_KEPT:+, }${f##*/} is no JSON object" ;;
    esac
  done
  [ -n "$checker" ] && { PRIORITY_FILE=$checker FOCUS_HOLDS=1; return 0; }
  return 1
}
[[ $DATA == "$HOME"/* ]] && SHOWN="~${DATA#"$HOME"}" || SHOWN=$DATA
# The factory's settings by their real path in this checkout, never through the data folder's link, which any session can repoint at settings of its own.
SETTINGS="$REPO/scripts/factory-settings.json"
HERDR_DIR=${PLAYGROUND_HERDR_DIR:-${DESK_HERDR_DIR:-$DATA/herdr}}
PINS="$DATA/backends"
RESUME_DIR="$DATA/resume"
ROSTER_JSON="$DATA/roster.json"
# A setting as setting.ts prints it, JSON; empty when the render set cannot be trusted or no piece defines the key.
setting() { (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/playground/setting.ts" "$1" 2>/dev/null); }
# A string setting as text, and empty, exiting 0, when it is unset, not a string, or setting.ts refuses.
setting_text() { setting "$1" | python3 -I -c 'import json, sys; v = json.load(sys.stdin); print(v if isinstance(v, str) else "")' 2>/dev/null || true; }
# The code root: paths.codeRoot, else the folder that holds the factory's main checkout.
code_root() { local set; set=$(setting_text paths.codeRoot); echo "${set:-$(dirname "${PLAYGROUND_REPO:-$MAIN}")}"; }
# The folders whose trust prompt spawn.sh answers: the code root, and a folder in the home folder named for each org ext.links guards.
trusted_root() {
  local real root
  real=$(cd -P "$1" 2>/dev/null && pwd -P) || return 1
  for root in "$(code_root)" $(org_roots); do
    root=$(cd -P "$root" 2>/dev/null && pwd -P) || continue
    [[ $real/ == "$root"/* ]] && return 0
  done
  return 1
}
# A guard list of words as guard-list.ts prints it, JSON; its refusal on stderr, exiting 2, when the list cannot be trusted.
guard_list() { (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/playground/guard-list.ts" spawn.sh "$1"); }
# A folder in the home folder for each org ext.links guards.
org_roots() { setting --guarded-orgs | python3 -I -c 'import json, os, sys; [print(os.path.join(os.path.expanduser("~"), org)) for org in json.load(sys.stdin)]' 2>/dev/null; }
# The guarded org whose checkout $DIR is, as a folder on its path or as the owner of its GitHub origin, in any case, empty for none; exit 1, with why when it says, while the orgs ext.links guards do not read.
checkout_org() {
  local orgs origin
  orgs=$( (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/playground/setting.ts" --guarded-orgs) 2>&1) || { echo "$orgs"; return 1; }
  origin=$(git -C "${DIR:-/}" remote get-url origin 2>/dev/null) || origin=
  python3 -I -c 'import json, re, sys; parts = sys.argv[1].lower().split("/"); m = re.search(r"github\.com[:/]([\w.-]+)/", sys.argv[3]); owner = m.group(1).lower() if m else ""; print(next((o for o in json.loads(sys.argv[2]) if o in parts or o == owner), ""))' "${DIR:-}" "$orgs" "$origin" 2>/dev/null
}
# Claude Code keeps a folder's transcripts in the project folder named from its real path, each character outside [A-Za-z0-9] a hyphen.
PROJECTS="$(dirname "$REGISTRY")/projects"
project_of() { echo "$PROJECTS/$(sed 's/[^A-Za-z0-9]/-/g' <<<"$1")"; }

usage() {
  if [ $# -gt 0 ]; then
    printf 'spawn.sh: %s\n' "$1" >&2
  fi
  # every mode's line through the runtime record's, found by its first and next lines so an added line never cuts it
  awk '/^#   spawn\.sh /{p = 1} /^# <name> is/{exit} p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
refuse() {
  echo "spawn.sh refuses $NAME: $1" >&2
  exit "${REFUSE_CODE:-1}"
}
word() { [[ $1 =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; }
# One field of a session's roster row: nothing when the row has none or the roster does not read.
roster_field() {
  python3 -I - "$ROSTER_JSON" "$1" "$2" <<'PY' 2>/dev/null || true
import json, sys
try:
    agents = json.load(open(sys.argv[1])).get("agents") or []
    value = next((a.get(sys.argv[3]) for a in agents if isinstance(a, dict) and a.get("name") == sys.argv[2]), None)
    print(value if isinstance(value, str) else "")
except Exception:
    pass
PY
}
# A session's kind: the roster's for its name, which a name need not carry.
roster_kind() { roster_field "$1" kind; }
# The kind a name gives: a manager's or dispatcher's own name (sessions.names) or an old one (sessions.aliases), a new `<id>-<kind>` name's suffix (bun run name), else an old name's role prefix.
kind_of_name() {
  local named
  named=$(session_kind "$1")
  [ -z "$named" ] || { echo "$named"; return; }
  case "$1" in
    optimizer) echo optimizer ;;
    worker-* | reviewer-* | tester-* | runner-* | probe-*) echo "${1%%-*}" ;;
    *)
      if [[ $1 =~ ^[23456789bcdfghjkmnpqrstvwxyz]{6}-([a-z]+)$ ]]; then
        local suffix=${BASH_REMATCH[1]}
        [ -z "$(role_of_kind "$suffix")" ] || echo "$suffix"
      fi
      ;;
  esac
}
# The PLAYGROUND_ROLE a kind runs under: lead for any other manager kind (an orchestrator), nothing for a kind off the list.
role_of_kind() {
  case "$1" in
    worker | researcher) echo worker ;;
    reviewer | tester | runner | probe) echo "$1" ;;
    builder | ops | optimizer | planner) echo lead ;;
    dispatcher) echo dispatcher ;;
    *) case " $MANAGER_KINDS " in *" $1 "*) [ -z "$1" ] || echo lead ;; esac ;;
  esac
}

# A session's kind: the roster's, else the one its old name gives.
kind_of() {
  local kind
  kind=$(roster_kind "$1")
  [ -n "$(role_of_kind "$kind")" ] || kind=$(kind_of_name "$1")
  echo "$kind"
}
# The session holding a manager kind's seat, by roster.ts who; the kind's sessions.names name when roster.ts cannot run.
manager_of() { env $UNSET "$BUN" "$ROSTER" who "$1" 2>/dev/null || session_name "$1"; }
# The dispatcher holding slot $1 (1 Alpha, 2 Bravo), its sessions.names name when the roster cannot answer, with -2 for the second.
dispatcher_of() { env $UNSET "$BUN" "$ROSTER" who dispatcher "$1" 2>/dev/null || { [ "$1" = 2 ] && echo "$(session_name dispatcher)-2" || session_name dispatcher; }; }
# A manager's name and kind, one `<name> <kind>` line each, from sessions.names (the second dispatcher's `<dispatcher>-2` beside them), then sessions.aliases: read once SESSION_KINDS is set, below.
session_kind() { local n k; while read -r n k; do [ "$n" != "$1" ] || { echo "$k"; return; }; done <<<"$SESSION_KINDS"; }
session_name() { local n k; while read -r n k; do [ "$k" != "$1" ] || { echo "$n"; return; }; done <<<"$SESSION_KINDS"; }
# The second dispatcher's own name is a dispatcher's name, from sessions.names or sessions.aliases, with -2.
second_dispatcher() { [ "${1%-2}" != "$1" ] && [ "$(session_kind "${1%-2}")" = dispatcher ]; }
# The first dispatcher, a dispatcher (its caller reads KIND) that holds slot 1 or is sessions.names' own and not the second, starts past every gate, by manager and by resume alike, so a restore brings the owner's dispatcher back at once.
first_dispatcher() { [ "$1" = "$(dispatcher_of 1)" ] || { [ "$(session_kind "$1")" = dispatcher ] && ! second_dispatcher "$1"; }; }
# A resume's refusal that a later restore clears with no change: a gate holding it over a reading that falls, or focus standing for another session. A gate that cannot read its input or reads a bad setting is a fault, which waiting never ends. Focus's refusal ends in its free-text reason, so both patterns read the line before it.
restore_waits() {
  local wait_re='the [a-z]+ gate holds it:|focus stands for' fault_re='cannot read|PLAYGROUND_LOAD_MULT is|holds no' line=${1%%, its reason \"*}
  [[ $line =~ $wait_re ]] && ! [[ $line =~ $fault_re ]]
}

# The live sessions: a registry file whose pid is alive with the start time the file records, in the form it records it, as the Dashboard reads them, but for a `claude -p` run (entrypoint sdk-cli), which holds no name. It prints a line, tab-separated pid, session id, folder and process start ("-" for a field the file lacks), for each live session named $1, the lowest pid first; with a folder in $2, for each one of another name whose folder is in it, its name last.
live_holders() {
  python3 - "$REGISTRY" "$1" "$REPO" "${2:-}" <<'PY'
import json, os, subprocess, sys

folder, wanted, repo, inside = sys.argv[1:5]
entries = {}
# Claude Code makes its sessions folder with its first session, so a Mac that never ran one holds no live session.
try:
    files = os.listdir(folder)
except FileNotFoundError:
    files = []
for file in files:
    stem = file[:-5]
    if not file.endswith(".json") or not stem.isdigit():
        continue
    try:
        with open(os.path.join(folder, file)) as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        data = {}
    entries[int(stem)] = data if isinstance(data, dict) else {}
me = os.getpid()
pids = [me, *entries]
# each pid's start from ps, else from the kernel's process table (ptable.py), since Claude Code's sandbox refuses the setuid ps
try:
    listing = subprocess.run(
        ["ps", "-o", "pid=,lstart=", "-p", ",".join(str(p) for p in pids)],
        capture_output=True,
        env=dict(os.environ, LC_ALL="C", TZ="UTC"),
        text=True,
    ).stdout
except OSError:
    listing = ""
starts = {}
for line in listing.splitlines():
    parts = line.split(None, 1)
    if len(parts) == 2 and parts[0].isdigit():
        starts[int(parts[0])] = " ".join(parts[1].split())
if me not in starts:
    sys.path.insert(0, os.path.join(repo, "scripts", "ops"))
    import ptable
    starts = {pid: start for pid in pids if (start := ptable.started(pid))}
if me not in starts:
    sys.exit("neither ps nor the kernel's process table listed this process")
def field(value):
    return " ".join(value.split()) if isinstance(value, str) and value.strip() else "-"
# A procStart of digits alone is Linux's, clock ticks since boot, so its pid's start is field 22 of /proc/<pid>/stat, as api/hono/src/lib/sessions/proc-start.ts reads it; PROC is PLAYGROUND_PROC under the test sandbox's marker alone, else /proc.
PROC = (os.environ.get("TEST_SANDBOX_HOME") and os.environ.get("PLAYGROUND_PROC")) or "/proc"
def ticks(pid):
    try:
        with open(os.path.join(PROC, str(pid), "stat")) as handle:
            return handle.read().rsplit(")", 1)[1].split()[19]
    except (OSError, IndexError):
        return None
for pid, data in sorted(entries.items()):
    start = data.get("procStart")
    now = ticks(pid) if isinstance(start, str) and start.isascii() and start.isdigit() else starts.get(pid)
    if now is None or (isinstance(start, str) and " ".join(start.split()) != now):
        continue
    if data.get("entrypoint") == "sdk-cli":
        continue
    line = [pid, field(data.get("sessionId")), field(data.get("cwd")), now]
    if inside:
        cwd = data.get("cwd")
        if data.get("name") != wanted and isinstance(cwd, str) and (os.path.realpath(cwd) + "/").startswith(os.path.realpath(inside) + "/"):
            print(*line, field(data.get("name")), sep="\t")
    elif data.get("name") == wanted:
        print(*line, sep="\t")
PY
}
# The capacity gate, whose gates and rules playbook's SPAWN.md, Capacity gate, holds in order; python exits 0 printing a past line for each skip and then ok, or the refusal for refuse() to print.
# The login a launch runs on with no --account, from Claude Code's config, which the launch reads from ~ when it drops inscope's folder.
own_config() { if [ -n "$UNSET" ]; then echo "$HOME/.claude.json"; else echo "${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"; fi; }
gate_capacity() {
  # run-slot's room, for the slots gate (SPAWN.md's gate 3)
  room=
  if [ "$MODE" = worker ]; then
    room=$(RUN_SLOT_OPS="$DATA/ops" bash "$REPO/scripts/ops/run-slot.sh" room 2>/dev/null) || room=
    [ -n "$room" ] || room=unread
  fi
  # an --ssh probe's load and memory gates read its target, through the System view's peer read
  target=
  [ -z "$SSH_HOST" ] || target=$("$BUN" --no-env-file "$REPO/packages/scripts/src/spawn/peer-gate.ts" "$SSH_HOST" "$SSH_KEY") || target="{\"problem\": \"peer-gate.ts failed\"}"
  verdict=$(
    KEYCHAIN_SERVICE="$KEYCHAIN" python3 -I - "$DATA" "$ACCOUNT" "$BACKEND" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" "$(own_config)" "${CHECK:+check}" "$GATES" $ITEM "$ROLE" "$room" "${FIRST:+first}" "${PRIORITY_FILE:-}" "${JUST_CLOSED:-}" "$NAME" "$OWN_LOGIN" "${READS_ONLY:+reads-only}" "$ROSTER_JSON" "$MODE" "$SSH_HOST" "$target" "${LOCAL_CAP:-}" "$WORKERS_SIDE" <<'PY'
import datetime as dt
import glob
import json
import math
import os
import re
import subprocess
import sys

data_dir, account, backend, config_dir, own_config, check, gates, size, units, role, room, first, priority, just_closed, session, own_pick, reads_only, roster_path, mode, host, target, local_cap, workers_side = sys.argv[1:24]
log_path = os.path.join(data_dir, "ops", "capacity.jsonl")
units = int(units)
gates = json.loads(gates)
now = dt.datetime.now(dt.timezone.utc)
readings = {}
on_seat = False  # an --account start on the own login that seat_start moves onto its seat token
bare_seat = False  # a start with no --account that lands on the own login's seat token while its Claude Code login has ended
if host:
    readings["host"] = host
    try:
        target = json.loads(target)
    except ValueError:
        target = {"problem": target}
    if not isinstance(target, dict):
        target = {"problem": "peer-gate.ts printed no reading"}

# The first dispatcher starts past a failing gate, so the owner always has one: the skip is kept and the gates after it still read, its login pick included.
skips = []

class Skip(Exception):
    pass

def refuse(gate, detail):
    if first:
        skips.append((gate, detail))
        raise Skip
    row_fields()
    row = {"at": now.isoformat(timespec="seconds").replace("+00:00", "Z"), "detail": detail, "gate": gate, "readings": readings, "session": session, "verdict": "refused"}
    try:
        os.makedirs(os.path.dirname(log_path), exist_ok=True)
        with open(log_path, "a") as f:
            f.write(json.dumps(row, sort_keys=True) + "\n")
    except OSError:
        pass
    print(f"the {gate} gate holds it: {detail}")
    sys.exit(0)

def from_iso(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return dt.datetime.fromtimestamp(value, dt.timezone.utc)
        except (OverflowError, OSError, ValueError):
            raise ValueError(f"not a time: {value!r}")
    return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))

def sysctl_int(name):
    out = subprocess.run(["sysctl", "-n", name], capture_output=True, text=True)
    try:
        return int(out.stdout.strip())
    except ValueError:
        return None

# whether Claude Code's sandbox refuses sysctl reading name, as it does every kern.memorystatus_* reading
def sandbox_refuses(name):
    return "not permitted" in subprocess.run(["sysctl", "-n", name], capture_output=True, text=True).stderr

# Each reading takes macOS's command first and, where it does not read, Linux's /proc text (packages/scripts/src/ops-machine/readings.ts takes the same sources), and is None when neither reads, never 0; source names where each gate's reading came from, for its lines.
# PROC is the folder that text comes from: PLAYGROUND_PROC under the test sandbox's marker alone (TEST_SANDBOX_HOME), where a test points it at recorded text, so a session that sets it cannot feed a gate a reading; else /proc.
PROC = (os.environ.get("TEST_SANDBOX_HOME") and os.environ.get("PLAYGROUND_PROC")) or "/proc"
source = {"cpu_idle": "top -l 2 -n 0", "free": "sysctl kern.memorystatus_level", "load5": "sysctl vm.loadavg", "pressure": "sysctl kern.memorystatus_vm_pressure_level", "swapins": "vm_stat"}

def proc_text(name):
    try:
        with open(os.path.join(PROC, name)) as f:
            return f.read()
    except OSError:
        return None

# name's text now and once the sleep program has slept a second (a program, so a test's fake can move the second read's text in), or None when either does not read
def proc_pair(name):
    first = proc_text(name)
    if first is None:
        return None
    subprocess.run(["sleep", "1"])
    second = proc_text(name)
    return None if second is None else (first, second)

def loads_of(text):
    words = text.replace("{", " ").replace("}", " ").replace(",", " ").split()
    try:
        return float(words[0]), float(words[1])
    except (IndexError, ValueError):
        return None

# (load1, load5) from sysctl, else Linux's /proc/loadavg, else uptime, since Claude Code's sandbox refuses the sysctl command's name lookup; None when none reads
def loadavg():
    loads = loads_of(subprocess.run(["sysctl", "-n", "vm.loadavg"], capture_output=True, text=True).stdout)
    if loads is None:
        loads = loads_of(proc_text("loadavg") or "")
        if loads is not None:
            source["load5"] = "/proc/loadavg"
    if loads is None:
        out = subprocess.run(["uptime"], capture_output=True, text=True, env=dict(os.environ, LC_ALL="C")).stdout
        loads = loads_of(out.rpartition("load average")[2].lstrip("s:"))
    return loads

# the core count: sysctl's hw.ncpu, else the cpu<n> lines of Linux's /proc/stat, else Python's count
def cores_count():
    n = sysctl_int("hw.ncpu") or len(re.findall(r"^cpu\d+ ", proc_text("stat") or "", re.M))
    return n or os.cpu_count()

# the memory pressure level: sysctl's, else Linux's PSI in /proc/pressure/memory on macOS's scale, 4 (critical) once full avg10 is 10% or more, 2 (warn) once some avg10 is, else 1 (the 10% lines are estimated, from Android's lmkd, which acts on memory stalls of 70 to 100 ms a second)
def pressure_level():
    level = sysctl_int("kern.memorystatus_vm_pressure_level")
    if level is not None:
        return level
    avg = dict(re.findall(r"^(some|full) avg10=([0-9.]+)", proc_text("pressure/memory") or "", re.M))
    if len(avg) < 2:
        return None
    source["pressure"] = "/proc/pressure/memory"
    return 4 if float(avg["full"]) >= 10 else 2 if float(avg["some"]) >= 10 else 1

# the free share: sysctl's, else MemAvailable's whole share of MemTotal in Linux's /proc/meminfo
def free_share():
    free = sysctl_int("kern.memorystatus_level")
    if free is not None:
        return free
    kb = dict(re.findall(r"^(MemTotal|MemAvailable):\s+(\d+) kB", proc_text("meminfo") or "", re.M))
    if len(kb) < 2 or int(kb["MemTotal"]) == 0:
        return None
    source["free"] = "/proc/meminfo"
    return int(kb["MemAvailable"]) * 100 // int(kb["MemTotal"])

# the CPU's idle share from top's second sample, as run-slot's gauges read it (the first reads since boot), else idle and iowait's share of every field over two of Linux's /proc/stat reads a second apart, or None when neither reads
def cpu_idle():
    try:
        out = subprocess.run(["top", "-l", "2", "-n", "0"], capture_output=True, text=True, timeout=10).stdout
        shares = re.findall(r"^CPU usage:.* ([0-9.]+)% idle", out, re.M)
        if len(shares) == 2:
            return float(shares[1])
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    pair = proc_pair("stat")
    try:
        # user, nice, system, idle, iowait, irq, softirq, steal (guest time is counted in user already)
        a, b = ([int(n) for n in re.search(r"^cpu\s+(.*)$", text, re.M).group(1).split()[:8]] for text in pair)
    except (AttributeError, TypeError, ValueError):
        return None
    total = sum(b) - sum(a)
    if total <= 0:
        return None
    source["cpu_idle"] = "/proc/stat"
    return round((b[3] + b[4] - a[3] - a[4]) * 100 / total, 2)

# the CPU's (idle, total) ticks since boot: idle and iowait of every field on Linux's /proc/stat cpu line, else macOS's host_statistics (HOST_CPU_LOAD_INFO's user, system, idle and nice), or None when neither reads
def cpu_ticks():
    try:
        fields = [int(n) for n in re.search(r"^cpu\s+(.*)$", proc_text("stat") or "", re.M).group(1).split()[:8]]
        return fields[3] + fields[4], sum(fields)
    except (AttributeError, IndexError, ValueError):
        pass
    try:
        import ctypes
        lib = ctypes.CDLL(None)
        lib.mach_host_self.restype = ctypes.c_uint32
        info, count = (ctypes.c_uint32 * 4)(), ctypes.c_uint32(4)
        if lib.host_statistics(lib.mach_host_self(), 3, info, ctypes.byref(count)) == 0:
            return info[2], sum(info)
    except (AttributeError, OSError):
        pass
    return None

# the CPU's idle share since the ticks sample nearest 5 minutes back, one 4 to 6 minutes back in ops/cpu-ticks.jsonl, which each call appends its own ticks to, keeping the last 15 minutes; None with no such sample or no ticks
def cpu_idle5():
    path = os.path.join(data_dir, "ops", "cpu-ticks.jsonl")
    kept = []
    try:
        # errors="replace", so a line that is not UTF-8 fails its own parse alone and the gate still runs
        with open(path, errors="replace") as f:
            for line in f:
                try:
                    row = json.loads(line)
                    age = (now - from_iso(row["at"])).total_seconds()
                    if 0 <= age <= 900 and all(type(row[k]) is int for k in ("idle", "total")):
                        kept.append((age, row))
                except (KeyError, TypeError, ValueError):
                    continue
    except OSError:
        pass
    ticks = cpu_ticks()
    if ticks is None:
        return None
    share = None
    back = [(abs(age - 300), row) for age, row in kept if 240 <= age <= 360]
    if back:
        row = min(back, key=lambda b: b[0])[1]
        idle, total = ticks[0] - row["idle"], ticks[1] - row["total"]
        if total > 0 and 0 <= idle <= total:
            share = round(idle * 100 / total, 2)
    kept.append((0, {"at": now.isoformat(timespec="seconds").replace("+00:00", "Z"), "idle": ticks[0], "total": ticks[1]}))
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(f"{path}.{os.getpid()}", "w") as f:
            f.writelines(json.dumps(row, sort_keys=True) + "\n" for _, row in kept)
        os.replace(f"{path}.{os.getpid()}", path)
    except OSError:
        pass
    return share

# every row carries the CPU's idle share now (cpu_idle) and over about 5 minutes (cpu_idle5), the free share and reads_only, read here when its gates did not read them, for the Planner's read of the load gate; an --ssh probe's row takes its target's free share and no CPU reading
def row_fields():
    if host:
        readings.setdefault("free", target.get("free") if isinstance(target.get("free"), int) else None)
    else:
        if "cpu_idle" not in readings:
            readings["cpu_idle"] = cpu_idle()
        if "cpu_idle5" not in readings:
            readings["cpu_idle5"] = cpu_idle5()
        if "free" not in readings:
            readings["free"] = free_share()
    readings.setdefault("reads_only", bool(reads_only))

# the swap-ins a second as the median of 3 one-second samples, so one burst (a page-in that spikes a single second) holds no start while a sustained rate does: vm_stat -c 4 1's three rows after its since-boot row under a header naming each column, else pswpin's rises over 3 seconds in Linux's /proc/vmstat, or None when neither reads
SWAPIN_SAMPLES = 3

def swapins():
    try:
        rows = [line.split() for line in subprocess.run(["vm_stat", "-c", str(SWAPIN_SAMPLES + 1), "1"], capture_output=True, text=True, timeout=10 + SWAPIN_SAMPLES, check=True).stdout.splitlines()]
        header = next(i for i, row in enumerate(rows) if "swapins" in row)
        column = rows[header].index("swapins")
        samples = [int(row[column]) for row in rows[header + 2:]]
        if len(samples) == SWAPIN_SAMPLES:
            return sorted(samples)[SWAPIN_SAMPLES // 2]
    except (IndexError, OSError, StopIteration, subprocess.SubprocessError, ValueError):
        pass
    texts = [proc_text("vmstat")]
    for _ in range(SWAPIN_SAMPLES):
        if texts[-1] is None:
            return None
        subprocess.run(["sleep", "1"])
        texts.append(proc_text("vmstat"))
    try:
        counts = [int(re.search(r"^pswpin (\d+)$", text, re.M).group(1)) for text in texts]
    except (AttributeError, TypeError):
        return None
    rises = [b - a for a, b in zip(counts, counts[1:])]
    if min(rises) < 0:
        return None
    source["swapins"] = "/proc/vmstat"
    return sorted(rises)[SWAPIN_SAMPLES // 2]

def load(name):
    path = os.path.join(data_dir, name)
    if not os.path.exists(path):
        return None, f"it cannot read {path} (no such file)"
    try:
        with open(path) as f:
            return json.load(f), None
    except (OSError, ValueError):
        return None, f"it cannot read {path} (does not read)"

def read(name):
    data, detail = load(name)
    if detail:
        refuse("usage", detail)
    return data

def pct(part, whole):
    return float(part) / float(whole) * 100

def fmt(x):
    return f"{x:g}"

# a manager (spawn.sh's dispatcher and lead roles) over the load line passes while the CPU reads IDLE_MIN% idle or more, run-slot's default bar for slots 2 to 6 (after a reboot load5 still carries the boot's spike and every settled start still counts, so the line held the managers' restore at 63% idle)
MANAGER_ROLES = ("dispatcher", "lead")
IDLE_MIN = 40

def manager_room():
    if role not in MANAGER_ROLES:
        return False
    readings["cpu_idle"] = cpu_idle()
    return readings["cpu_idle"] is not None and readings["cpu_idle"] >= IDLE_MIN

# what keeps any other start over the load line from passing on the idle share, [] when it passes: IDLE_MIN% idle now, IDLE_MIN% idle over the last 5 minutes, and load5 under the cores; a reading that is missing counts as not idle, and an --ssh probe has none, since its target's peer read holds no idle share
def idle_misses(load5, cores):
    if host:
        return [f"no idle share of {host} reads"]
    readings["cpu_idle"], readings["cpu_idle5"] = cpu_idle(), cpu_idle5()
    misses = []
    for key, when in (("cpu_idle", "now"), ("cpu_idle5", "over the last 5 minutes")):
        if readings[key] is None:
            misses.append(f"the CPU's idle share {when} does not read")
        elif readings[key] < IDLE_MIN:
            misses.append(f"the CPU reads {readings[key]:g}% idle {when}, under {IDLE_MIN}%")
    if load5 >= cores:
        misses.append(f"load5 {load5:.2f} is not under the {cores} cores")
    return misses

if backend in ("glm", "local") and not host:
    starts = "a GLM session" if backend == "glm" else "a local session"
    try:
        # a GLM or local session draws no Claude usage, so it has its own gate: load5 under gates.glmLoad5Max, memory pressure 1 and swap-ins under gates.glmSwapinsMax a second (swapins(), the median of 3 seconds), here; an --ssh one takes the target's load and memory gates below
        loads = loadavg()
        if loads is None:
            refuse("load", "it cannot read the load average (sysctl vm.loadavg or uptime), nor Linux's /proc/loadavg")
        readings["load1"], readings["load5"] = loads
        if readings["load5"] >= gates["glmLoad5Max"]:
            refuse("load", f"load5 is {readings['load5']:.2f} ({source['load5']}), and {starts} starts under {fmt(gates['glmLoad5Max'])}")
        readings["pressure"] = pressure_level()
        if readings["pressure"] is None and sandbox_refuses("kern.memorystatus_vm_pressure_level"):
            readings["memory"] = "pressure level refused by the sandbox, so the swap-ins alone decide"
        elif readings["pressure"] is None:
            refuse("memory", "it cannot read the pressure level (sysctl kern.memorystatus_vm_pressure_level), nor Linux's /proc/pressure/memory")
        elif readings["pressure"] != 1:
            refuse("memory", f"pressure level is {readings['pressure']} ({source['pressure']}), and {starts} starts at 1 alone")
        readings["swapins"] = swapins()
        if readings["swapins"] is None:
            refuse("memory", "it cannot read the swap-ins (vm_stat -c 4 1), nor Linux's /proc/vmstat")
        if readings["swapins"] >= gates["glmSwapinsMax"]:
            refuse("memory", f"swap-ins are {readings['swapins']}/s ({source['swapins']}), and {starts} starts under {fmt(gates['glmSwapinsMax'])}/s")
    except Skip:
        pass
else:
    try:
        # 1 load: max(load1, load5), its row's load_gate beside the real load1 and load5, plus the starts the log holds from the last gates.startsWindow seconds, on the --ssh target for a start there and on this machine otherwise
        if host:
            if "problem" in target or not all(isinstance(target.get(k), (int, float)) for k in ("cores", "load1", "load5")):
                refuse("load", f"it cannot read {host}'s load and memory over ssh ({target.get('problem', 'no reading')})")
            load1, load5, cores = target["load1"], target["load5"], target["cores"]
            source["load5"] = f"{host}'s /proc/loadavg"
        else:
            loads = loadavg()
            if loads is None:
                refuse("load", "it cannot read the load average (sysctl vm.loadavg or uptime), nor Linux's /proc/loadavg")
            load1, load5 = loads
            cores = cores_count()
            if cores is None:
                refuse("load", "it cannot read the core count (sysctl hw.ncpu), nor Linux's /proc/stat")
        readings["load1"], readings["load5"], readings["load_gate"] = load1, load5, max(load1, load5)
        readings["cores"] = cores
        # a small start adds tokens rather than CPU, since every heavy run queues in run-slot, so it takes its own line (gates.smallLoadMult); PLAYGROUND_LOAD_MULT wins for the call that sets it
        mult, mult_name = (gates["smallLoadMult"], "gates.smallLoadMult") if size == "small" else (1.0, None)
        raw_mult = os.environ.get("PLAYGROUND_LOAD_MULT")
        if raw_mult is not None:
            mult_name = "PLAYGROUND_LOAD_MULT"
            try:
                mult = float(raw_mult)
            except ValueError:
                mult = 0.0
            if not (math.isfinite(mult) and mult > 0):
                readings["load_mult"] = raw_mult
                refuse("load", f"PLAYGROUND_LOAD_MULT is {raw_mult}; set a number above 0, or unset it for the gate's own line")
        readings["size"] = size
        readings["units"] = units
        readings["load_mult"] = mult
        cap = cores * mult
        starts = 0
        # this factory's starts (a pass row, or a first dispatcher's skipped one), then each peer's (slots.peers) from its own log, read only, since the load average lags a start on either side; a row counts only on the machine it ran on, its readings' host or this one
        for path in [log_path] + [os.path.join(p, "capacity.jsonl") for p in gates["peers"] if isinstance(p, str)]:
            try:
                # errors="replace", so a line that is not UTF-8 fails its own parse alone and every good row still counts
                with open(path, errors="replace") as f:
                    for line in f:
                        try:
                            row = json.loads(line)
                        except ValueError:
                            continue
                        if not isinstance(row, dict) or row.get("verdict") not in ("pass", "skipped"):
                            continue
                        if ((row.get("readings") or {}).get("host") if isinstance(row.get("readings"), dict) else None) != (host or None):
                            continue
                        try:
                            if (now - from_iso(row["at"])).total_seconds() <= gates["startsWindow"]:
                                weight = (row.get("readings") or {}).get("units") if isinstance(row.get("readings"), dict) else None
                                starts += weight / 2 if weight in (1, 2, 3) else 1
                        except (KeyError, TypeError, ValueError):
                            continue
            except OSError:
                pass
        readings["starts"] = starts
        # the reserves nest: a start that is not small keeps gates.smallReserve for small items, so a big plan never blocks the small ones, and a small worker keeps gates.reviewReserve for the checkers, which start small
        share = (gates["reviewReserve"] if role == "worker" else 0) if size == "small" else gates["smallReserve"]
        keep = cap * share
        readings["reserve"] = keep
        # a load at or over the line refuses unless the CPU reads idle now and over 5 minutes with load5 under the cores (idle_misses), but a --priority start passes while a priority file passes it (PRIORITY_FILE), since priority work comes first, a resume of a row spawn.sh closed live in the last 15 minutes passes (JUST_CLOSED), since that session already counts in the load, and a manager passes while the CPU reads idle now (manager_room); load_pass names the way a start passed, and the memory gate still reads them all
        if priority:
            readings["priority"] = priority
        elif just_closed:
            readings["just_closed"] = just_closed
        if readings["load_gate"] + starts < cap - keep:
            readings["load_pass"] = "under the line"
        elif priority:
            readings["load_pass"] = "priority"
        elif just_closed:
            readings["load_pass"] = "just closed"
        elif manager_room():
            readings["load_pass"] = "manager"
        elif role not in MANAGER_ROLES and not (misses := idle_misses(load5, cores)):
            readings["load_pass"] = "idle share"
        else:
            at = (
                f"{cap:g}, the {cores} cores at {mult_name} {mult:g}"
                if mult != 1
                else f"the {cores} cores"
            )
            at = f"{at} on {host}" if host else at
            at = f"at or over {at}" if not keep else f"at or over {cap - keep:g}: {at}, less the {keep:g} kept for {'checkers (gates.reviewReserve; this start is a small worker)' if size == 'small' else f'small items (this start is {size})'}"
            idle = f"; an idle CPU does not pass it, since {' and '.join(misses)}" if role not in MANAGER_ROLES else f", and the CPU's idle share, which passes a manager at {IDLE_MIN}% or more, does not read (top -l 2 -n 0), nor Linux's /proc/stat" if readings["cpu_idle"] is None else f", and the CPU reads {readings['cpu_idle']:g}% idle ({source['cpu_idle']}), under the {IDLE_MIN}% a manager needs to pass it"
            refuse("load", f"max(load1, load5) is {readings['load_gate']:.2f} (load1 {load1:.2f}, load5 {load5:.2f}) and {starts:g} started in the last {fmt(gates['startsWindow'] / 60)} minutes, {at}{idle}. Wait for it to fall, or close a session that is done, and run it again.")
    except Skip:
        pass

    try:
        # 2 memory; on an --ssh target its free share alone, which the peer read gives; where Claude Code's sandbox refuses the pressure level and free share, the swap-ins stand in, under GLM's line
        if not host:
            readings["pressure"] = pressure_level()
        if host:
            readings["free"] = target.get("free")
            if not isinstance(readings["free"], int):
                refuse("memory", f"it cannot read {host}'s free share over ssh ({target.get('problem', 'no MemAvailable in its /proc/meminfo')})")
            if readings["free"] < gates["memoryFreeMin"]:
                refuse("memory", f"free is {readings['free']}% ({host}'s /proc/meminfo), {gates['memoryFreeMin']}% is the floor. Close a session there or wait for its memory to free, and run it again.")
        elif readings["pressure"] is None and sandbox_refuses("kern.memorystatus_vm_pressure_level"):
            readings["memory"] = "pressure level and free share refused by the sandbox"
            readings["swapins"] = swapins()
            if readings["swapins"] is None:
                refuse("memory", "the sandbox refuses the pressure level, and it cannot read the swap-ins (vm_stat -c 4 1), nor Linux's /proc/vmstat")
            if readings["swapins"] >= gates["glmSwapinsMax"]:
                refuse("memory", f"the sandbox refuses the pressure level, and swap-ins are {readings['swapins']}/s ({source['swapins']}), {fmt(gates['glmSwapinsMax'])}/s is the line. Close a session or wait for the pressure to pass, and run it again.")
        else:
            if readings["pressure"] is None:
                refuse("memory", "it cannot read the pressure level (sysctl kern.memorystatus_vm_pressure_level), nor Linux's /proc/pressure/memory")
            if readings["pressure"] not in (1, 2):
                refuse("memory", f"pressure level is {readings['pressure']} ({source['pressure']}), 1 or 2 passes")
            readings["free"] = free_share()
            if readings["free"] is None:
                refuse("memory", "it cannot read the free share (sysctl kern.memorystatus_level), nor Linux's /proc/meminfo")
            if readings["free"] < gates["memoryFreeMin"]:
                refuse("memory", f"free is {readings['free']}% ({source['free']}), {gates['memoryFreeMin']}% is the floor. Close a session or wait for the pressure to pass, and run it again.")
        # paging, for a fresh worker start alone (room is read for one), since free memory counts compressible pages
        if room and "swapins" not in readings:
            readings["swapins"] = swapins()
            if readings["swapins"] is None:
                refuse("memory", "it cannot read the swap-ins (vm_stat -c 4 1), nor Linux's /proc/vmstat")
            if readings["swapins"] >= gates["glmSwapinsMax"]:
                free = f", while free reads {readings['free']}% ({source['free']}), which counts compressible pages" if "free" in readings else ""
                refuse("memory", f"swap-ins are {readings['swapins']}/s ({source['swapins']}), {fmt(gates['glmSwapinsMax'])}/s is the line{free}. Close a session or wait for the paging to pass, and run it again.")
    except Skip:
        pass

# 3 slots (SPAWN.md's gate 3)
try:
    # a reads-only worker runs nothing through run-slot, so its room never holds it
    if room and reads_only:
        readings["reads_only"] = True
    elif room:
        try:
            lanes, held, free, waiters = (int(n) for n in room.split())
        except ValueError:
            refuse("slots", "it cannot read run-slot's lanes and queue (run-slot.sh room)")
        readings.update(lanes=lanes, lanes_free=free, lanes_held=held, waiters=waiters)
        # a full queue holds a fresh worker so admitted runs finish first, but priority work comes first, as at the load gate
        if priority:
            readings["priority"] = priority
        elif free == 0 and waiters > 0:
            short = "run-slot has no lane open" if lanes == 0 else f"run-slot's {lanes} lanes are all held" if held >= lanes else f"{held} of run-slot's {lanes} lanes are held and the rest lack the load units for a run"
            refuse("slots", f"{short}, and {waiters} {'run waits' if waiters == 1 else 'runs wait'} in its queue (run-slot.sh room). Wait for the queue to drain, or close a worker that is done, and run it again.")
except Skip:
    pass

# 4 sessions (SPAWN.md's gate 4)
CAPPED = re.compile(r"(worker|reviewer|tester)-.+|.+-(worker|reviewer|tester)")
LIVE = ("starting", "waiting", "working")

# The roster's named rows, [] with no roster, None when it does not read.
def roster_rows():
    try:
        with open(roster_path) as f:
            agents = json.load(f).get("agents") or []
    except FileNotFoundError:
        agents = []
    except (OSError, ValueError, AttributeError):
        return None
    return [a for a in agents if isinstance(a, dict) and isinstance(a.get("name"), str)] if isinstance(agents, list) else []

# A resume of the session's own live row brings back work already running.
def resumes_live(rows):
    own = next((a for a in rows if a["name"] == session), {})
    return mode == "resume" and own.get("status") in LIVE

try:
    cap = gates["sessionCap"]
    if cap and role in ("worker", "reviewer", "tester"):
        rows = roster_rows()
        if rows is None:
            refuse("sessions", f"it cannot read {roster_path} (does not read)")
        live = sorted(a["name"] for a in rows if a["name"] != session and a.get("status") in LIVE and a.get("priority") != "1" and not a.get("machine") and CAPPED.fullmatch(a["name"]))
        readings.update(session_cap=cap, sessions=len(live))
        # priority work comes first, as at the load and slots gates, and a live resume (resumes_live), or one of a row spawn.sh closed live in the last 15 minutes (JUST_CLOSED), brings back a session the count held
        if priority:
            readings["priority"] = priority
        elif resumes_live(rows) or just_closed:
            readings["counted"] = True
        elif len(live) >= cap:
            refuse("sessions", f"{len(live)} live {'worker or checker' if len(live) == 1 else 'workers and checkers'} in the roster ({', '.join(live)}), and gates.sessionCap is {cap}. Wait for one to end, or close a session that is done, and run it again.")
except Skip:
    pass

# 5 usage: the launching backend's own window
try:
    readings["backend"] = backend or "claude"
    # usage.accounts' rows parked until a later time (parkedUntil), by email: no new session starts on one, picked or named
    parked = {}
    for row in gates["accounts"]:
        try:
            if from_iso(row["parkedUntil"]) > now:
                parked[row["email"].lower()] = row["parkedUntil"]
        except (KeyError, TypeError, ValueError, AttributeError):
            pass
    # One login's reading: what it read, and why it is over the gate (None when it passes).
    def judge(name, usage, limit, writer):
        seen = {}
        try:
            written = from_iso(usage["writtenAt"])
        except (KeyError, TypeError, ValueError):
            return seen, f"it cannot read {name} (does not read)"
        age = int((now - written).total_seconds() // 60)
        if age >= limit:
            return seen, f"{name} was written {age} minutes ago (writtenAt), {limit} is its limit. {writer}"
        rate = usage.get("rate_limits")
        if not isinstance(rate, dict):
            return seen, f"{name} holds no rate_limits (does not read)"
        try:
            week = rate["seven_day"]
            resets = from_iso(week["resets_at"])
            week_pct = week["used_percentage"]
            if isinstance(week_pct, bool) or not isinstance(week_pct, (int, float)):
                raise TypeError
        except (KeyError, TypeError, ValueError):
            return seen, f"{name} holds no week share (seven_day.used_percentage with seven_day.resets_at)"
        five = rate.get("five_hour")
        five_hour = five.get("used_percentage") if isinstance(five, dict) else None
        if isinstance(five_hour, bool) or not isinstance(five_hour, (int, float)):
            five_hour = None  # no 5-hour window: an account Anthropic gives no 5-hour limit, so none, never 0%
        seen["fiveHour"] = "none" if five_hour is None else five_hour
        # each window stops only at the account's real limit, 100%, so a start or a resume spends all of it, and a window whose reset has passed holds no stop; an unreadable 5-hour reset still stops
        if five_hour is not None and five_hour >= 100:
            try:
                reset_at = from_iso(five["resets_at"])
                reset = f"{reset_at:%H:%M} UTC"
            except (KeyError, TypeError, ValueError):
                reset_at, reset = None, "later"
            if reset_at is None or reset_at > now:
                return seen, f"the 5-hour window is at {fmt(five_hour)}% ({name} five_hour.used_percentage), 100 is its limit. It resets {reset}."
        seen["week"] = week_pct
        if week_pct >= 100 and resets > now:
            return seen, f"the week is at {fmt(week_pct)}% ({name} seven_day.used_percentage), 100 is its limit. It resets {resets:%a %H:%M} UTC."
        return seen, None

    if account:
        if account.lower() in parked:
            refuse("usage", f"--account {account} is parked until {parked[account.lower()]} (usage.accounts parkedUntil). Name another account, or none, so it starts on the login the pick takes")
        # a week at 100% leaves no room on any login, so a reading that names the account (usage.json, stored-login.json or a usage-<name>.json) refuses it before its week resets.
        names = ["usage.json", "ops/usage/stored-login.json"] + [os.path.basename(p) for p in sorted(glob.glob(os.path.join(data_dir, "usage-*.json")))]
        for name in names:
            data, detail = load(name)
            if detail or not isinstance(data, dict) or str(data.get("account") or "").lower() != account.lower():
                continue
            try:
                week = data["rate_limits"]["seven_day"]
                week_pct, resets = week["used_percentage"], from_iso(week["resets_at"])
            except (KeyError, TypeError, ValueError):
                continue
            if isinstance(week_pct, (int, float)) and not isinstance(week_pct, bool) and week_pct >= 100 and resets > now:
                readings["week"] = week_pct
                refuse("usage", f"--account {account}: its week reads {fmt(week_pct)}% ({name} seven_day.used_percentage) until {resets:%a %H:%M} UTC. Name another account, or, for a session that may run on this machine's login, none, so it starts on the login the pick takes")
        # usage.json's accounts map holds every account's week as login-flip reads it, a week past its weekReset read as 0, so a full one refuses too, naming the account with the most room as most_room() in ops/unstick/run.py picks it: the lowest week under 100.
        own_usage, own_detail = load("usage.json")
        accounts = own_usage.get("accounts") if not own_detail and isinstance(own_usage, dict) else None
        weeks = {}
        for acct, entry in accounts.items() if isinstance(accounts, dict) else []:
            acct_week = entry.get("week") if isinstance(entry, dict) else None
            if not isinstance(acct_week, (int, float)) or isinstance(acct_week, bool):
                continue
            try:
                acct_reset = from_iso(entry.get("weekReset"))
            except (TypeError, ValueError):
                acct_reset = None
            weeks[str(acct).lower()] = (str(acct), 0 if acct_reset and acct_reset <= now else acct_week, acct_reset)
        if account.lower() in weeks:
            _, week_pct, resets = weeks[account.lower()]
            if week_pct >= 100 and resets:
                readings["week"] = week_pct
                roomiest = min(((acct, week) for key, (acct, week, _) in weeks.items() if key != account.lower() and week < 100), key=lambda pair: pair[1], default=None)
                hint = f"Name {roomiest[0]}, the account with the most room (its week reads {fmt(roomiest[1])}%), or, for a session that may run on this machine's login, none" if roomiest else "No account in usage.json's accounts has room; wait for a week to reset"
                refuse("usage", f"--account {account}: its week reads {fmt(week_pct)}% (usage.json accounts) until {resets:%a %H:%M} UTC. {hint}")
        # its own usage-<local part>.json, which the ops tick's other-logins beat writes every 30 minutes (account-watch.py), judged by a bare start's limits while under its hour; with none fresh, the check skips
        name = f"usage-{account.split('@')[0]}.json"
        other, other_detail = load(name)
        try:
            age = (now - from_iso(other["writtenAt"])).total_seconds() / 60 if not other_detail and str(other.get("account") or "").lower() == account.lower() else None
        except (AttributeError, KeyError, TypeError, ValueError):
            age = None
        if age is None or age >= 60:
            readings["usage"] = f"skipped (--account {account}: this machine holds no {name} for it under 60 minutes old, which the ops tick's other-logins beat writes)"
        else:
            seen, detail = judge(name, other, 60, "")
            readings.update(seen)
            if detail:
                refuse("usage", f"--account {account}: {detail}. Name another account, or none, so it starts on the login the pick takes")
    elif backend == "glm":
        beat = read("ops/ops-zai-usage.json")
        if not isinstance(beat, dict) or beat.get("lastResult") != "ok":
            refuse("usage", f"the zai usage job's last beat is not ok ({beat.get('lastResult') if isinstance(beat, dict) else 'unread'}, ops-zai-usage.json)")
        try:
            age = (now - from_iso(beat["lastBeatAt"])).total_seconds()
            cycle = beat["cycleSeconds"]
            if isinstance(cycle, bool) or not isinstance(cycle, (int, float)) or cycle <= 0:
                raise ValueError
            cycles = math.ceil(age / cycle)
        except (KeyError, TypeError, ValueError):
            refuse("usage", "it cannot read ops-zai-usage.json (does not read)")
        if cycles > 3:
            refuse("usage", f"the zai usage job's last beat is {cycles} cycles old (ops-zai-usage.json), 3 is the limit")
        zai = read("zai-usage.json")
        try:
            five = zai["windows"]["fiveHour"]
            five_pct = pct(five["used"], five["cap"])
        except (KeyError, TypeError):
            five_pct = None
        balance = zai.get("balance") if isinstance(zai, dict) else None
        if isinstance(balance, dict) and balance.get("empty") is True:
            readings["balance"] = "empty"
            refuse("usage", f"the GLM balance is empty (zai-usage.json balance, a GLM session's 429 [1113] at {balance.get('seenAt', 'an unread time')}). Top it up at Z.ai: the gate lets GLM starts try again an hour after that failure.")
        if five_pct is None:
            refuse("usage", "zai-usage.json holds no five-hour window")
        readings["fiveHour"] = five_pct
        if five_pct >= 95:
            refuse("usage", f"the 5-hour window is at {fmt(five_pct)}% of its credits (zai-usage.json windows.fiveHour), 95 is its cap. Wait for the window to reset, or close a session, and run it again.")
        try:
            week = zai["windows"]["week"]
            week_pct = pct(week["used"], week["cap"])
        except (KeyError, TypeError):
            week_pct = None
        readings["week"] = week_pct
    elif backend == "local":
        # a local session draws no Claude usage: its own window is the sessions this machine's model server takes at once, which the model switch sizes, and the speed each keeps, which the keep beat reads from /metrics (local-cap.ts read both before the gate)
        gate = json.loads(local_cap)
        cap, cap_from, speed = gate["cap"], gate["from"], gate["speed"]
        rows = roster_rows()
        if rows is None:
            refuse("usage", f"it cannot read {roster_path} (does not read), so it cannot count the local sessions")
        def pinned_local(name):
            try:
                with open(os.path.join(data_dir, "backends", name), errors="replace") as f:
                    return f.read().split() in [pin.split() for pin in gate["pins"]]
            except OSError:
                return False
        live = sorted(a["name"] for a in rows if a["name"] != session and a.get("status") in LIVE and pinned_local(a["name"]))
        readings.update(local_cap=cap, local_sessions=len(live))
        # a just-closed row's lane may be another session's by now, and the server's cap is a hard limit, so its resume meets the count as a start does
        if resumes_live(rows):
            readings["counted"] = True
        elif len(live) >= cap:
            refuse("usage", f"{len(live)} live local sessions ({', '.join(live)}), and the local model {gate['where']} serves {cap} at once ({cap_from}). Wait for one to end, close a session that is done, or start it on --backend glm or claude.")
        elif speed:
            # a request waiting refuses at any n; the decode and first-token terms need samples, and the decode term reads only beside live local sessions, whose share of the server it is
            n, tps, ttft = len(live), speed["decodeTps"], speed["ttftMean"]
            readings.update(local_speed=speed)
            later = "Wait for the next keep beat, close a session that is done, or start it on --backend glm or claude."
            if speed["waiting"] > 0:
                refuse("usage", f"the local model here has {speed['waiting']} request{'' if speed['waiting'] == 1 else 's'} waiting, so one more session would queue behind them. {later}")
            if n and tps is not None and tps * n / (n + 1) < gate["minTps"]:
                refuse("usage", f"each of the {n} live local sessions decodes {tps:.1f} tokens a second, so one more would leave about {tps * n / (n + 1):.1f}, under the speed floor of {gate['minTps']} (localModels.minTps). {later}")
            if ttft is not None and ttft >= gate["maxFirstTokenSeconds"]:
                refuse("usage", f"the local model here takes {ttft:.1f} s on average to a first token, at or over the first-token floor of {gate['maxFirstTokenSeconds']} s (localModels.maxFirstTokenSeconds). {later}")
    else:
        # this machine's own login (usage.json, which ops-usage writes every 5 minutes) and each other login with a usage-<name>.json,
        # which ops-usage writes for the stored login and the ops tick's other-logins beat (account-watch.py <email>) every 30 minutes for another; another login's week moves slowly, so its reading holds for an hour.
        # why the own login's stored reading reads nothing, from run.py's stored-login-status.json while it is under 15 minutes old: its Claude Code login ended (loginEnded), or its access token expired (tokenExpired), which Claude Code refreshes only while it runs
        login_status, _ = load("ops/usage/stored-login-status.json")
        try:
            status_fresh = (now - from_iso(login_status["writtenAt"])).total_seconds() < 15 * 60
        except (KeyError, TypeError, ValueError):
            status_fresh = False
        login_ended = login_status["loginEnded"] if status_fresh and isinstance(login_status.get("loginEnded"), str) and login_status["loginEnded"] else None
        expired_cause = "its Claude Code access token has expired (stored-login-status.json tokenExpired), and Claude Code refreshes it only while it runs: opening Claude Code refreshes it, the owner's /login brings it back, and `playground accounts add` keeps a seat token for it" if status_fresh and not login_ended and login_status.get("tokenExpired") is True else None
        # an --account start on the own login whose stored-login.json gives no reading (stale or missing), or whose fresh status reads loginEnded whichever account usage.json reads, starts on the login's seat token under usage.keychainService, as a second login does, judged as a probed login is by login-flip.json's seen reading of it, which run.py's seat probe keeps; the item's existence alone is checked, with no -w, and inside the sandbox it is left to the new pane, as keychain_has does
        def seat_start(email, stale):
            service = os.environ.get("KEYCHAIN_SERVICE", "")
            if subprocess.run(["security", "find-generic-password", "-s", service, "-a", email], capture_output=True).returncode:
                if os.environ.get("SANDBOX_RUNTIME") == "1":
                    print(f"spawn.sh: the sandbox closes the Keychain to this shell, so the new pane checks the {service} item for {email}", file=sys.stderr)
                elif login_ended:
                    return "stored-login.json", {}, f"its Claude Code login has ended (loginEnded: {login_ended}), and the Keychain holds no {service} item for it to start on. The owner's /login in Claude Code brings the login back, and `playground accounts add` keeps a seat token for it", False
                else:
                    return "stored-login.json", {}, stale, False
            flip, _ = load("ops/usage/login-flip.json")
            # run.py probes each account login-flip.json's accounts lists, else its rotation pool's, so a seat on neither list is never read
            listed = flip.get("accounts") if isinstance(flip, dict) else None
            if not listed and isinstance(flip, dict) and isinstance(flip.get("rotation"), dict) and isinstance(flip["rotation"].get("pool"), list):
                listed = [e.get("account") for e in flip["rotation"]["pool"] if isinstance(e, dict)]
            probed = isinstance(listed, list) and any(isinstance(a, str) and a.lower() == email.lower() for a in listed)
            name = "login-flip.json seen"
            later = "ops-usage probes it every 14 minutes; wait for its next run and try again" if probed else f"ops-usage probes only the accounts login-flip.json lists, and it does not list {email}: add it to usage.accounts, or to login-flip.json's accounts while that list is set"
            entries = flip.get("seen") if isinstance(flip, dict) else None
            s = next((r for a, r in entries.items() if isinstance(a, str) and a.lower() == email.lower() and isinstance(r, dict)), None) if isinstance(entries, dict) else None
            if s is None:
                return name, {}, f"{'its Claude Code login has ended (loginEnded: ' + login_ended + ')' if login_ended else stale.rstrip('.')}, and login-flip.json holds no seen reading of {email} to judge its seat token by. {later}", False
            rate = {"seven_day": {"used_percentage": s.get("week"), "resets_at": s.get("weekReset")}}
            if isinstance(s.get("five"), (int, float)):
                rate["five_hour"] = {"used_percentage": s["five"], "resets_at": s.get("fiveReset")}
            seen, detail = judge(name, {"rate_limits": rate, "writtenAt": s.get("at")}, 60, later + ".")
            limited = s.get("limitedUntil")
            if detail is None and isinstance(limited, (int, float)) and not isinstance(limited, bool) and limited > now.timestamp():
                detail = f"its account is limited until {from_iso(limited):%Y-%m-%d %H:%M} UTC (login-flip.json seen limitedUntil)"
            return name, seen, detail, True

        usage, detail = load("usage.json")
        own = usage.get("account") if isinstance(usage, dict) else None
        writer = "The ops-usage job writes it every 5 minutes; wait for its next run and try again."
        try:
            with open(own_config) as f:
                runs_on = (json.load(f).get("oauthAccount") or {}).get("emailAddress")
        except Exception:
            runs_on = None
        # a usage.json never written, as on a fresh install before ops-usage first runs, passes: the gate paces spending, and Anthropic's own limits still bind the login. One that exists is judged.
        if not os.path.exists(os.path.join(data_dir, "usage.json")):
            seen, detail = {"usage": "unread (usage.json not yet written)"}, None
        else:
            # usage.json naming the config's own login, as on a machine with that one login, is the stored login's reading, so an expired access token is its stale reading's cause too
            own_reading = not isinstance(runs_on, str) or not runs_on or not isinstance(own, str) or runs_on.lower() == own.lower()
            seen, detail = judge("usage.json", usage, 15, f"It reads nothing because {expired_cause}." if expired_cause and own_reading else writer) if not detail else ({}, detail)
        logins = [(own or "this machine's login", "usage.json", None, seen, detail)]
        # a bare start runs on the config's own login; while usage.json reads another account (the factory's), that login is judged by ops-usage's stored-login.json, failing when the file is missing, stale or names another account (but for seat_start below), and the factory becomes a login --account reaches.
        if isinstance(runs_on, str) and runs_on and own and runs_on.lower() != own.lower():
            name = "ops/usage/stored-login.json"
            stored, stored_detail = load(name)
            named = stored.get("account") if isinstance(stored, dict) else None
            if not stored_detail and (not isinstance(named, str) or named.lower() != runs_on.lower()):
                stored_detail = f"{name} reads {named or 'no account'}, not {runs_on}, the login a start with no --account runs on"
            # an expired access token is the stale reading's cause, named in place of a run to wait for
            stored_writer = f"It reads nothing because {expired_cause}." if expired_cause else writer
            if stored_detail and stored is None and expired_cause:
                stored_detail = f"{stored_detail}. {stored_writer}"
            stored_seen, stored_detail = judge(name, stored, 15, stored_writer) if not stored_detail else ({}, stored_detail)
            stored_name = "stored-login.json"
            if own_pick and stored_detail and not stored_seen:
                stored_name, stored_seen, stored_detail, on_seat = seat_start(runs_on, stored_detail)
            logins = [(runs_on, stored_name, None, stored_seen, stored_detail), (own, "usage.json", own, seen, detail)]
        # a start with no --account, a resume's included, judges the own login it would land on by its seat token while loginEnded stands, since the config login stops at /login; with no seat it is refused and the pick takes another login
        if not own_pick and login_ended and isinstance(runs_on, str) and runs_on:
            seat_name, seat_seen, seat_detail, seated = seat_start(runs_on, f"its Claude Code login has ended (loginEnded: {login_ended})")
            logins[0] = (runs_on, seat_name, runs_on if seated else None, seat_seen, seat_detail)
        known = {login[0].lower() for login in logins}
        # a login usage.accounts no longer lists is one the factory no longer holds, so its last reading is no candidate, while the list holds a Claude row
        held = {row["email"].lower() for row in gates["accounts"] if isinstance(row, dict) and isinstance(row.get("email"), str) and row.get("provider") in (None, "claude")}
        def passed_over(email):
            return email.lower() in known or bool(held) and email.lower() not in held
        # usage.json's own account too, while it reads another than the machine's own login, which leads the list and always counts
        logins = logins[:1] + [login for login in logins[1:] if not held or login[0].lower() in held]
        for path in sorted(glob.glob(os.path.join(data_dir, "usage-*.json"))):
            name = os.path.basename(path)
            try:
                with open(path) as f:
                    other = json.load(f)
            except (OSError, ValueError):
                other = None
            email = other.get("account") if isinstance(other, dict) else None
            if not isinstance(email, str) or not email or passed_over(email):
                continue
            seen, detail = judge(name, other, 60, "ops-usage writes the stored login's every 5 minutes, and the ops tick's other-logins beat (account-watch.py <email>) every other account's every 30 minutes.")
            logins.append((email, name, email, seen, detail))
            # a refused file leaves the account open to its login-flip reading below
            if detail is None:
                known.add(email.lower())
        # each account login-flip probes, from its reading in login-flip.json's seen, so the split's accounts reach the pick with no usage-<name>.json of their own
        try:
            with open(os.path.join(data_dir, "ops", "usage", "login-flip.json")) as f:
                flip_seen = json.load(f).get("seen") or {}
        except Exception:
            flip_seen = {}
        for email, s in sorted(flip_seen.items()) if isinstance(flip_seen, dict) else []:
            if not isinstance(email, str) or "@" not in email or passed_over(email) or not isinstance(s, dict):
                continue
            rate = {"seven_day": {"used_percentage": s.get("week"), "resets_at": s.get("weekReset")}}
            if isinstance(s.get("five"), (int, float)):
                rate["five_hour"] = {"used_percentage": s["five"], "resets_at": s.get("fiveReset")}
            name = "login-flip.json seen"
            seen, detail = judge(name, {"rate_limits": rate, "writtenAt": s.get("at")}, 60, "login-flip.py probes it each ops tick.")
            logins.append((email, name, email, seen, detail))
            if detail is None:
                known.add(email.lower())
        # an --account start on the own login whose fresh status reads loginEnded starts on its seat token whichever account usage.json reads and however fresh stored-login.json is, since the config login stops at /login; it is judged as that login alone, as below
        if own_pick and login_ended and not on_seat:
            seat_name, seat_seen, seat_detail, on_seat = seat_start(own_pick, f"its Claude Code login has ended (loginEnded: {login_ended})")
            logins = [(own_pick, seat_name, None, seat_seen, seat_detail)]
        logins = [(email, name, acct, seen, f"it is parked until {parked[email.lower()]} (usage.accounts parkedUntil)" if email.lower() in parked else detail) for email, name, acct, seen, detail in logins]
        # --account naming the own login: that login alone, judged as a bare start judges it, refused on its reading's failure and never split
        if own_pick:
            logins = logins[:1]
            if logins[0][4]:
                readings.update(logins[0][3])
                refuse("usage", f"--account {own_pick}, this machine's own login: {logins[0][4]}")
            if on_seat:
                readings["account"] = own_pick
        passing = [login for login in logins if login[4] is None]
        if not passing:
            readings.update(logins[0][3])
            if len(logins) == 1:
                # the one login this machine reads is parked: name each usage.accounts Claude row neither parked nor read here, the way out on a machine with one login
                only = str(logins[0][0]).lower()
                others = [row["email"] for row in gates["accounts"] if isinstance(row, dict) and isinstance(row.get("email"), str) and row.get("provider") in (None, "claude") and row["email"].lower() not in parked and row["email"].lower() != only] if only in parked else []
                refuse("usage", logins[0][4] + (f". usage.accounts also lists {', '.join(others)}, not parked and not signed in on this machine: sign one in with Add account in the Dashboard's Settings, then start it again" if others else ""))
            readings["logins"] = {f"{email} ({name})": detail for email, name, _, _, detail in logins}
            refuse("usage", "every login is over it: " + "; ".join(f"{email} ({name}): {detail}" for email, name, _, _, detail in logins))
        # the workers' side of a fresh sides.json while it passes, then the first passing login usage.accounts lists, in its order, an own account (the Own account switch, `own` on its row) after every other, so one account is spent before the next and an own one last; with none listed, login-flip.py's split, under 30 minutes old (two of the ops tick's 15-minute beats), picks among the passing logins it shares by smooth weighted round robin over split-picks.json (playbook's SPAWN.md, --account), else the lowest week
        claude_rows = [row for row in gates["accounts"] if isinstance(row, dict) and isinstance(row.get("email"), str)]
        order = [row["email"].lower() for row in sorted(claude_rows, key=lambda row: bool(row.get("own")))]
        side = next((login for login in passing if workers_side and login[0].lower() == workers_side.lower()), None)
        listed = side or next((login for email in order for login in passing if login[0].lower() == email), None)
        flip_dir = os.path.join(data_dir, "ops", "usage")
        try:
            with open(os.path.join(flip_dir, "login-flip.json")) as f:
                split = json.load(f)["split"]
            shares = {a.lower(): v for a, v in split["shares"].items()} if now.timestamp() - split["at"] < 1800 and not own_pick and not listed else {}
        except Exception:
            shares = {}
        shared = {login[0]: shares[login[0].lower()] for login in passing if isinstance(shares.get(login[0].lower()), (int, float)) and shares[login[0].lower()] > 0}
        if shared:
            picks_path = os.path.join(flip_dir, "split-picks.json")
            try:
                with open(picks_path) as f:
                    credit = {a: float(c) for a, c in json.load(f).items() if a in shared}
            except Exception:
                credit = {}
            for a, share in shared.items():
                credit[a] = credit.get(a, 0) + share
            pick = max(shared, key=lambda a: credit[a])
            credit[pick] -= sum(shared.values())
            if not check:
                try:
                    with open(f"{picks_path}.{os.getpid()}", "w") as f:
                        json.dump(credit, f)
                    os.replace(f"{picks_path}.{os.getpid()}", picks_path)
                except OSError:
                    pass
            chosen = next(login for login in passing if login[0] == pick)
            readings["share"] = shared[pick]
        else:
            chosen = listed or min(passing, key=lambda login: login[3].get("week", 0))
            if listed:
                readings["pick"] = "sides.json" if side else "usage.accounts"
        readings.update(chosen[3])
        bare_seat = not own_pick and bool(login_ended) and isinstance(chosen[2], str) and chosen[2].lower() == str(runs_on).lower()
        if len(logins) > 1:
            readings["logins"] = {f"{email} ({name})": detail or (f"week {fmt(seen['week'])}%" if "week" in seen else seen["usage"]) for email, name, _, seen, detail in logins}
        if chosen[2]:
            readings["account"] = chosen[2]
except Skip:
    pass

row_fields()
row = {"at": now.isoformat(timespec="seconds").replace("+00:00", "Z"), "gate": None, "readings": readings, "session": session, "verdict": "check" if check else "pass"}
if skips:
    row.update(detail="; ".join(d for _, d in skips), gate=", ".join(g for g, _ in skips), verdict="check" if check else "skipped")
try:
    with open(log_path, "a") as f:
        f.write(json.dumps(row, sort_keys=True) + "\n")
except OSError:
    pass
# each skip's words without the refusal's advice to run it again, since this start goes ahead; the pattern stays outside the f-string, where macOS's own python3 (3.9, on launchd's PATH) refuses a backslash
advice = re.compile(r"\. Wait for|\. Close a session|; wait for its next run")
for gate, detail in skips:
    words = advice.split(detail)[0]
    print(f"past the first dispatcher starts past the {gate} gate, which would hold another start: {words}")
why = f"next in the account split ({fmt(readings['share'] * 100)}% of new sessions)" if "share" in readings else "the workers' side in ops/session-resume/sides.json, with room" if readings.get("pick") == "sides.json" else "the first login in usage.accounts with room" if readings.get("pick") else "the login with the most room this week"
if any(gate == "usage" for gate, _ in skips):
    print("ok")
elif own_pick and on_seat:
    print(f"ok {own_pick} --account {own_pick} is this machine's own login, whose {'Claude Code login has ended (loginEnded: ' + login_ended + ')' if login_ended else 'stored reading reads nothing'}, so it starts on its seat token, the split skipped: its week is at {fmt(readings['week'])}% ({chosen[1]})")
elif own_pick:
    week = f"its week is at {fmt(readings['week'])}%" if "week" in readings else f"its usage {readings.get('usage', 'unread')}"
    print(f"ok - --account {own_pick} is this machine's own login, so it starts there, the split skipped: {week} ({chosen[1]})")
elif bare_seat:
    print(f"ok {readings['account']} no --account, so it starts on {readings['account']}, this machine's own login, whose Claude Code login has ended (loginEnded: {login_ended}), so it starts on its seat token, {why}: its week is at {fmt(readings['week'])}% ({chosen[1]})")
elif readings.get("account"):
    print(f"ok {readings['account']} no --account, so it starts on {readings['account']}, {why}: its week is at {fmt(readings['week'])}% ({chosen[1]})")
elif "logins" in readings:
    print(f"ok - no --account, so it stays on {chosen[0]}, {why}: its week is at {fmt(readings['week'])}% ({chosen[1]})")
else:
    print("ok")
PY
  ) || refuse "it cannot read the machine's readings"
  # A first dispatcher's skips come first, one line each, before the verdict's own.
  while [[ $verdict == "past "*$'\n'* ]]; do
    line=${verdict%%$'\n'*}
    echo "spawn.sh: ${line#past }"
    verdict=${verdict#*$'\n'}
  done
  case "$verdict" in
    ok) ;;
    "ok "*)
      pick=${verdict#ok }
      pick=${pick%% *}
      # the own login on its seat token: seat_start checked its item, and check_account refuses the own login by name
      [ "$pick" = - ] || { ACCOUNT=$pick; PICKED=1; if [ "$pick" = "$OWN_LOGIN" ] || [[ $verdict == "ok $pick no --account, so it starts on $pick, this machine's own login, "* ]]; then plain_account; else check_account; fi; }
      echo "spawn.sh: ${verdict#ok "$pick" }"
      ;;
    *) refuse "$verdict" ;;
  esac
}

# --account, --autocompact, --backend, --harness, --model, --effort, --brief, --pr, --reports-to, --title, --in, --memory, --check, --priority, --reads-only, --remote-control, --sandbox, --ssh, --key and --force may sit anywhere among the words; the rest are the mode's.
ACCOUNT=
PICKED=
BACKEND=
LOCAL_PORT=
HARNESS=
GLM_ACCOUNT=
GLM_GIVEN=
# usage.accounts sits mid-list, since an empty list prints an empty line, which a last line would lose. The models a session runs on (models.*) and the capacity gate's lines (gates.*) are settings, each in the docs' list of keys, so changing one is a settings write, never an edit here.
MODEL_SETTINGS=$(env $UNSET "$BUN" "$REPO/packages/scripts/src/playground/setting.ts" --text models.claude models.default models.checker models.glm models.glmKeychainService \
  gates.glmLoad5Max gates.glmSwapinsMax gates.memoryFreeMin gates.reviewReserve gates.sessionCap gates.smallLoadMult gates.smallReserve gates.startsWindow usage.accounts usage.pinnedKinds sessions.names sessions.aliases context.window 2>&1) ||
  { echo "spawn.sh refuses: it cannot read the model and gate settings: $MODEL_SETTINGS" >&2; exit 1; }
{
  read -r CLAUDE_MODELS; read -r DEFAULT_MODEL; read -r CHECKER_MODEL; read -r GLM_ID; read -r GLM_KEYCHAIN
  read -r GLM_LOAD5_MAX; read -r GLM_SWAPINS_MAX; read -r MEMORY_FREE_MIN; read -r REVIEW_RESERVE; read -r SESSION_CAP; read -r SMALL_LOAD_MULT; read -r SMALL_RESERVE; read -r STARTS_WINDOW
  read -r USAGE_ACCOUNTS; read -r PINNED_KINDS; read -r SESSION_NAMES; read -r SESSION_ALIASES; read -r WINDOW
} <<<"$MODEL_SETTINGS"
SESSION_KINDS=$(python3 -I -c 'import json, sys; n, a = map(json.loads, sys.argv[1:3]); [print(*row) for row in [(v, k) for k, v in n.items()] + [(n["dispatcher"] + "-2", "dispatcher")] + list(a.items())]' "$SESSION_NAMES" "$SESSION_ALIASES")
# slots.peers, the ops folders of the other factories on this machine, whose starts the load gate counts beside this one's; none when unread
PEERS=$(setting slots.peers) || PEERS=; [ -n "$PEERS" ] || PEERS="[]"
GATES="{\"accounts\": ${USAGE_ACCOUNTS:-[]}, \"glmLoad5Max\": $GLM_LOAD5_MAX, \"glmSwapinsMax\": $GLM_SWAPINS_MAX, \"memoryFreeMin\": $MEMORY_FREE_MIN, \"peers\": $PEERS, \"reviewReserve\": $REVIEW_RESERVE, \"sessionCap\": $SESSION_CAP, \"smallLoadMult\": $SMALL_LOAD_MULT, \"smallReserve\": $SMALL_RESERVE, \"startsWindow\": $STARTS_WINDOW}"
MODELS=$(printf '%s\n' $CLAUDE_MODELS | awk '{ m[NR] = $0 } END { for (i = 1; i <= NR; i++) printf "%s%s", m[i], (i < NR - 1 ? ", " : i == NR - 1 ? " or " : "") }')
CLAUDE_MODEL=
EFFORT=
AUTOCOMPACT=
RESUME_BRIEF=
PR_ARG=
# An extension item a checker scores, <scope>/<kind>/<key>, checked as roster.ts and playground ext check one: the kinds are packages/settings' KINDS.
ITEM_FORM='[A-Za-z0-9][A-Za-z0-9-]*/(doc|learning|list|rule|script|skill|template)/[a-z0-9][a-z0-9._-]*'
REPORTS_TO=
TITLE_ARG=
IN_DIR=
MEMORY_DIR=
MEMORY_OFF=
CHECK=
PRIORITY=
READS_ONLY=
SANDBOX_ARG=
NAME_PROJECT=
SIZE=
RUNTIME=
REMOTE_CONTROL=
TOKEN_ONLY=
SSH_HOST=
SSH_KEY=
FORCE=
words=()
# Each flag with its value as given, but --ssh's and --key's, which a worker's start over --ssh hands the peer's spawn.sh
PEER_FLAGS=()
while [ $# -gt 0 ]; do
  given=("$@") had=${#words[@]}
  if [ "$1" = --account ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$ACCOUNT" ] || usage
    case "$2" in --*) usage "--account needs a value; \"$2\" starts with --" ;; esac
    ACCOUNT=$2
    shift 2
  elif [ "$1" = --backend ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$BACKEND" ] || usage
    case "$2" in --*) usage "--backend needs a value; \"$2\" starts with --" ;; esac
    BACKEND=$2
    shift 2
  elif [ "$1" = --server ]; then
    [ $# -ge 2 ] && [ -z "$LOCAL_PORT" ] && [[ $2 =~ ^[1-9][0-9]*$ ]] || usage "--server takes a port, once"
    LOCAL_PORT=$2
    shift 2
  elif [ "$1" = --harness ]; then
    [ $# -ge 2 ] && [ -z "$HARNESS" ] || usage "--harness takes claude-code or codex, once"
    case "$2" in claude-code | codex) HARNESS=$2 ;; *) usage "--harness takes claude-code or codex, not \"$2\"" ;; esac
    shift 2
  elif [ "$1" = --model ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$CLAUDE_MODEL" ] || usage "--model takes one of $MODELS, once"
    case "$2" in --*) usage "--model needs a value; \"$2\" starts with --" ;; esac
    CLAUDE_MODEL=$2
    shift 2
  elif [ "$1" = --effort ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$EFFORT" ] || usage "--effort takes one of low, medium, high, xhigh or max, once"
    case "$2" in --*) usage "--effort needs a value; \"$2\" starts with --" ;; esac
    EFFORT=$2
    shift 2
  elif [ "$1" = --autocompact ]; then
    [ $# -ge 2 ] && [ -z "$AUTOCOMPACT" ] && [[ $2 =~ ^[1-9]([0-9]{2,3}k|[0-9]{5,6})$ ]] || usage "--autocompact takes a window of 100k tokens or more, as 200k or 200000, once"
    AUTOCOMPACT=$2
    shift 2
  elif [ "$1" = --pr ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$PR_ARG" ] || usage "--pr takes the PR a checker serves, once"
    pr_form="^(#?[1-9][0-9]*|https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/(pull|issues)/[1-9][0-9]*|$ITEM_FORM)\$"
    IFS=, read -ra prs_named <<<"$2"
    for one in "${prs_named[@]}"; do
      [[ $one =~ $pr_form ]] || usage "--pr takes a PR's URL or its number alone, comma-separated, an issue's URL beside one for a PR not yet opened, or an extension item as <scope>/<kind>/<key>, not \"$2\""
    done
    PR_ARG=$2
    shift 2
  elif [ "$1" = --reports-to ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$REPORTS_TO" ] || usage "--reports-to takes a session name, once"
    case "$2" in --*) usage "--reports-to needs a value; \"$2\" starts with --" ;; esac
    REPORTS_TO=$2
    shift 2
  elif [ "$1" = --title ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$TITLE_ARG" ] || usage "--title takes a plain title, once"
    case "$2" in --*) usage "--title needs a value; \"$2\" starts with --" ;; esac
    TITLE_ARG=$2
    shift 2
  elif [ "$1" = --in ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$IN_DIR" ] || usage "--in takes a folder, once"
    case "$2" in --*) usage "--in needs a value; \"$2\" starts with --" ;; esac
    IN_DIR=$2
    shift 2
  elif [ "$1" = --memory ]; then
    [ $# -ge 2 ] && [ -z "$MEMORY_DIR$MEMORY_OFF" ] && [[ $2 == /* || $2 == off ]] || usage "--memory takes an absolute folder or off, once"
    if [ "$2" = off ]; then MEMORY_OFF=1; else MEMORY_DIR=$2; fi
    shift 2
  elif [ "$1" = --runtime ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$RUNTIME" ] || usage
    case "$2" in
      --*) usage "--runtime needs a value; \"$2\" starts with --" ;;
      herdr) ;;
      *) usage "--runtime takes herdr alone, not \"$2\"" ;;
    esac
    RUNTIME=$2
    shift 2
  elif [ "$1" = --size ]; then
    [ $# -ge 2 ] && [ -z "$SIZE" ] || usage "--size takes small, medium or big, once"
    case "$2" in small | medium | big) SIZE=$2 ;; *) usage "--size takes small, medium or big, not \"$2\"" ;; esac
    shift 2
  elif [ "$1" = --check ]; then
    CHECK=1
    shift
  elif [ "$1" = --priority ]; then
    PRIORITY=1
    shift
  elif [ "$1" = --reads-only ]; then
    READS_ONLY=1
    shift
  elif [ "$1" = --sandbox ]; then
    SANDBOX_ARG=1
    shift
  elif [ "$1" = --force ]; then
    FORCE=1
    shift
  elif [ "$1" = --remote-control ]; then
    [ $# -ge 2 ] && [ -z "$REMOTE_CONTROL" ] && word "$2" || usage "--remote-control takes a name of lowercase words joined by hyphens, once"
    REMOTE_CONTROL=$2
    shift 2
  elif [ "$1" = --ssh ]; then
    # a plain user@host, which never starts with -, so ssh never reads it as an option
    [ $# -ge 2 ] && [ -z "$SSH_HOST" ] && [[ $2 =~ ^[a-z_][a-z0-9_-]*@[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || usage "--ssh takes a plain user@host, once"
    SSH_HOST=$2
    shift 2
  elif [ "$1" = --key ]; then
    [ $# -ge 2 ] && [ -z "$SSH_KEY" ] && [[ $2 == /* ]] || usage "--key takes an absolute path to a key file, once"
    SSH_KEY=$2
    shift 2
  elif [ "$1" = --brief ]; then
    [ $# -ge 2 ] && [ -n "$2" ] && [ -z "$RESUME_BRIEF" ] || usage
    case "$2" in --*) usage "--brief needs a value; \"$2\" starts with --" ;; esac
    RESUME_BRIEF=$2
    shift 2
  else
    words+=("$1")
    shift
  fi
  [[ ${given[0]} =~ ^--(ssh|key)$ ]] || [ ${#words[@]} -gt "$had" ] || PEER_FLAGS+=("${given[@]:0:${#given[@]}-$#}")
done
set -- ${words[@]+"${words[@]}"}

# herdr runs by the absolute path herdr's pin names, never a bare herdr, and only while that file is the pinned version and hash and the server $1 is running; hr then speaks to that server.
herdr_ready() {
  HERDR_SESSION_NAME=$1
  word "$HERDR_SESSION_NAME" || refuse "PLAYGROUND_HERDR_SESSION is a word, not $HERDR_SESSION_NAME"
  pinned=$(python3 -I - "$HERDR_DIR/pin.json" <<'PY'
import hashlib, json, os, sys
try:
    with open(sys.argv[1]) as f:
        pin = json.load(f)
    path, version, sha = pin["path"], pin["version"], pin["sha256"]
    assert all(isinstance(v, str) and v and "\n" not in v for v in (path, version, sha)) and os.path.isabs(path)
except Exception:
    sys.exit(1)
try:
    with open(os.path.realpath(path), "rb") as f:
        found = hashlib.sha256(f.read()).hexdigest()
except OSError:
    found = "unreadable"
print(path, version, sha, found, sep="\n")
PY
  ) || refuse "it cannot read the herdr pin $HERDR_DIR/pin.json ({path, sha256, version}); the ops-herdr job writes it"
  HERDR=$(sed -n 1p <<<"$pinned")
  pin_version=$(sed -n 2p <<<"$pinned")
  [ "$(sed -n 3p <<<"$pinned")" = "$(sed -n 4p <<<"$pinned")" ] ||
    refuse "herdr at $HERDR does not hash to its pin's sha256 ($HERDR_DIR/pin.json), so it is not the pinned copy"
  found_version=$("$HERDR" --version 2>/dev/null | head -1) || found_version=
  [ "$found_version" = "herdr $pin_version" ] ||
    refuse "herdr at $HERDR reads ${found_version:-nothing} on --version, and its pin names herdr $pin_version"
  hr() { env HERDR_SESSION="$HERDR_SESSION_NAME" HERDR_SOCKET_PATH="$HERDR_DIR/$HERDR_SESSION_NAME.sock" HERDR_CONFIG_PATH="$HERDR_DIR/config.toml" "$HERDR" "$@"; }
  # spawn.sh never starts or stops a server: a stop exits every pane, and the ops-herdr job owns both.
  hr status server --json 2>/dev/null | python3 -I -c 'import json, sys; sys.exit(0 if json.load(sys.stdin).get("running") is True else 1)' ||
    refuse "the herdr server $HERDR_SESSION_NAME is not running at $HERDR_DIR/$HERDR_SESSION_NAME.sock; playground, or bun run ops:herdr start, brings it up"
}

# What claude's sandbox needs on Linux, read in a POSIX shell: bwrap and socat on PATH, and a bwrap that opens the sandbox's network namespace, which Ubuntu 24.04's AppArmor refuses with no profile for it; one line a missing piece, then ok.
SANDBOX_NEEDS='if [ "$(uname -s)" = Linux ]; then
  for t in bwrap socat; do command -v "$t" >/dev/null 2>&1 || echo "missing $t"; done
  if command -v bwrap >/dev/null 2>&1 && ! e=$(bwrap --ro-bind / / --unshare-net true 2>&1 >/dev/null); then echo "apparmor $(printf "%s\n" "$e" | head -n 1)"; fi
fi
echo ok'
# A sandboxed start's claude exits in its pane, naming nothing here, when its machine lacks what the sandbox needs (failIfUnavailable), so that machine is read before the pane opens: an --ssh probe's over ssh, under the launch's PATH and with its first run finished there too, else this one; it installs nothing.
sandbox_ready() {
  local where said line why= signin=
  if [ -n "$SSH_HOST" ]; then
    where=$SSH_HOST
    # --remote-control also asks whether that machine holds a claude.ai sign-in, by the file's presence alone
    [ -z "$REMOTE_CONTROL" ] || signin='[ -f "$HOME/.claude/.credentials.json" ] || echo token-only; '
    said=$(ssh -i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$SSH_HOST" "PATH=\"\$HOME/.bun/bin:\$PATH\"; grep -Eq '\"hasCompletedOnboarding\"[[:space:]]*:[[:space:]]*true' \"\$HOME/.claude.json\" 2>/dev/null || echo onboarding; $signin$SANDBOX_NEEDS" </dev/null 2>&1) ||
      refuse "it cannot read $SSH_HOST over ssh ($(tail -n 1 <<<"$said"))"
  else
    where="this machine"
    said=$(bash -c "$SANDBOX_NEEDS" 2>&1) || refuse "it cannot read what this machine holds for claude's sandbox ($(tail -n 1 <<<"$said"))"
  fi
  [ "$(tail -n 1 <<<"$said")" = ok ] || refuse "it cannot read what $where holds for claude's sandbox ($(tail -n 1 <<<"$said"))"
  while IFS= read -r line; do
    case $line in
      token-only) TOKEN_ONLY=1 ;;
      onboarding) why+="; ~/.claude.json there lacks \"hasCompletedOnboarding\": true, so claude would wait on its first-run screens: start claude there once by hand" ;;
      "missing "*) why+="; ${line#missing } is not on PATH, and claude's sandbox needs it" ;;
      "apparmor "*) why+="; bwrap cannot open the sandbox's network namespace (${line#apparmor }): Ubuntu 24.04's kernel.apparmor_restrict_unprivileged_userns=1 refuses it unless an AppArmor profile lets bwrap use user namespaces" ;;
    esac
  done <<<"$said"
  [ -z "$why" ] || refuse "on $where ${why#; }, so its claude would exit in its pane (failIfUnavailable); spawn.sh installs nothing"
}

MODE=${1:-}
[ $# -gt 0 ] && shift
# A worktree's old copy can lack a fix the main checkout's has, so only the modes that start nothing (close, read) run from a copy that differs. A test's changed copy runs with its data folder inside the test sandbox, which no session's is, whatever marker its environment carries.
if [[ ! $MODE =~ ^(close|read)?$ ]] && [[ $DATA != "${TEST_SANDBOX_HOME:-none}"/* ]]; then
  compared=0
  cmp -s "$0" "$MAIN/scripts/spawn.sh" || compared=$?
  [ "$compared" -ne 1 ] || { echo "spawn.sh refuses: this copy, $REPO/scripts/spawn.sh, differs from the main checkout's, so it can lack a fix; run $MAIN/scripts/spawn.sh with the same words" >&2; exit 1; }
  [ "$compared" -eq 0 ] || { echo "spawn.sh refuses: it cannot compare this copy with the main checkout's, since $MAIN/scripts/spawn.sh is missing or cannot be read" >&2; exit 1; }
fi
[ -z "$REPORTS_TO" ] || [ "$MODE" = worker ] || usage "--reports-to is for a worker, not ${MODE:-no mode}"
[ -z "$IN_DIR" ] || [ "$MODE" = worker ] || usage "--in is for a worker, not ${MODE:-no mode}"
[ -z "$READS_ONLY" ] || [ "$MODE" = worker ] || usage "--reads-only is for a worker, not ${MODE:-no mode}"
[ -z "$FORCE" ] || [ "$MODE" = resume ] || usage "--force is for a resume, not ${MODE:-no mode}"
SANDBOX_ONLY="--sandbox is for a worker's, a reviewer's or a probe's start"
[ -z "$SANDBOX_ARG" ] || [[ $MODE =~ ^(worker|column|probe)$ ]] || usage "$SANDBOX_ONLY, not a ${MODE:-session}'s"
[ -z "$PR_ARG" ] || [[ $MODE =~ ^(column|resume)$ ]] || usage "--pr is for a reviewer's or tester's column or resume, not ${MODE:-no mode}"
[ -z "$TITLE_ARG" ] || [[ $MODE =~ ^(worker|column|resume)$ ]] || usage "--title is for a worker or a reviewer's or tester's column, not ${MODE:-no mode}"
# A probe alone runs with Remote Control, and a probe or a worker on another machine, a worker there under that machine's own spawn.sh, gate and guards; every other session stays here, where its gate, its guards and restore read it.
[ -z "$REMOTE_CONTROL" ] || [ "$MODE" = probe ] || usage "--remote-control is for a probe's start (spawn.sh probe), not a ${MODE:-session}'s"
for flag in ssh:"$SSH_HOST" key:"$SSH_KEY"; do
  [ -z "${flag#*:}" ] || [[ $MODE =~ ^(probe|worker)$ ]] || usage "--${flag%%:*} is for a probe's or a worker's start (spawn.sh probe or worker), not a ${MODE:-session}'s"
done
[ -z "$SSH_HOST" ] || [ -n "$SSH_KEY" ] || usage "--ssh needs --key <file>"
[ -z "$SSH_KEY" ] || [ -n "$SSH_HOST" ] || usage "--key needs --ssh <user@host>"
[ -z "$SSH_KEY" ] || { [ -f "$SSH_KEY" ] && [ -r "$SSH_KEY" ]; } || usage "--key names no readable file at $SSH_KEY"
# an exclusive cpu lease on the --ssh machine in the lease table (leases.json) keeps every start there off it, an eval run's included (PG-4075)
if [ -n "$SSH_HOST" ] && [ -e "$DATA/ops/leases.json" ] && held=$( (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/leases/cli.ts" --file "$DATA/ops/leases.json" holds cpu "${SSH_HOST#*@}") < /dev/null); then
  read -r held_machine held_until held_holder <<< "$held"
  NAME=${1:-$MODE}
  refuse "$held_holder holds $held_machine's cpu until $held_until, so no session starts on $SSH_HOST: start it here, or after that lease ends (bun run leases list)"
fi
# herdr 0.9.5 keeps a resume command only from a source that holds the pane through report-agent, and then shows that source's state in place of its own (measured: a 14s turn read idle throughout), so restore reruns the sessions spawn.sh itself listed, with ops-herdr's resume_agents_on_restore off. Each goes through resume, so the gate and the live-name check judge it, and a live one is left as it is.
if [ "$MODE" = restore ]; then
  NAME=restore
  [ $# -eq 0 ] && [ -z "$CHECK$ACCOUNT$AUTOCOMPACT$BACKEND$CLAUDE_MODEL$EFFORT$HARNESS$LOCAL_PORT$MEMORY_DIR$MEMORY_OFF$PRIORITY$RESUME_BRIEF$RUNTIME$SIZE" ] || usage "restore takes no other words"
  # One restore at a time: ops-herdr's start and its job's next cycle can both run one, and two resumes of a name both pass the live-name check until its claude writes its registry file, so it would start twice. The lock is a symlink naming its holder's pid and start time, so a holder that died, or a pid macOS handed on, frees it.
  LOCK="$RESUME_DIR/.restore.lock"
  ME=$(started $$)
  ME=${ME:-$$}
  mkdir -p "$RESUME_DIR"
  if ! ln -s "$ME" "$LOCK" 2>/dev/null; then
    HELD=$(readlink "$LOCK")
    if [ -n "$HELD" ] && [ "$HELD" = "$(started "${HELD%% *}")" ]; then
      echo "a restore is already running (pid ${HELD%% *}), so this one stops; nothing is wrong"
      exit 1
    fi
    rm -f "$LOCK"
    ln -s "$ME" "$LOCK" 2>/dev/null || { echo "a restore is already running, so this one stops; nothing is wrong"; exit 1; }
  fi
  trap '[ "$(readlink "$LOCK")" = "$ME" ] && rm -f "$LOCK"' EXIT
  # A function holds the heredoc, since macOS bash 3.2 misreads the # in a heredoc inside $( ). The roster is roster.ts's own, which runs without CLAUDE_CONFIG_DIR under inscope, as the TITLE read below does.
  # Each server restores the sessions its own records place there (a probes server restored nothing of its own on 18 Oct), a record with no server line being playground's, as every session before the line was.
  SERVER=${PLAYGROUND_HERDR_SESSION:-${DESK_HERDR_SESSION:-playground}}
  word "$SERVER" || refuse "PLAYGROUND_HERDR_SESSION is a word, not $SERVER"
  restore_list() {
    env $UNSET python3 -I - "$DATA" "$SERVER" "${USAGE_ACCOUNTS:-[]}" "$(own_config)" <<'PY'
import json, os, shlex, sys

lw, server = sys.argv[1], sys.argv[2]
# the accounts the factory holds, each usage.accounts row's email or GLM label and this machine's own login: a record's --account naming none of them, while a Claude row is listed, is dropped, so its resume picks a held login as a bare start does
rows = [r for r in json.loads(sys.argv[3]) if isinstance(r, dict)]
held = {str(r.get("email") or r.get("label") or "").lower() for r in rows}
# this machine's own login is held whether or not a row lists it, as a start's --account check holds it
try:
    held.add(str((json.load(open(sys.argv[4])).get("oauthAccount") or {}).get("emailAddress") or "").lower())
except (OSError, ValueError, AttributeError):
    pass
claude_listed = any(r.get("provider", "claude") == "claude" and isinstance(r.get("email"), str) for r in rows)
roster = os.path.join(lw, "roster.json")
try:
    agents = json.load(open(roster)).get("agents", []) if os.path.exists(roster) else []
    down = {a.get("name"): a.get("status") for a in agents if isinstance(a, dict) and a.get("status") in ("done", "ended", "parked", "paused")}
    # a checker's resume names the PRs its row serves, which every reviewer or tester start takes as --pr
    served = {}
    for a in agents:
        if isinstance(a, dict) and a.get("kind") in ("reviewer", "tester") and isinstance(a.get("name"), str):
            listed = a.get("prs") if isinstance(a.get("prs"), list) else []
            served[a["name"]] = ",".join(dict.fromkeys(u for u in [a.get("pr"), *listed] if isinstance(u, str) and u))
except (OSError, ValueError, AttributeError, TypeError):
    sys.exit("it cannot read the roster " + roster)

def skip(name, reason):
    print("skip\t" + name + "\t" + reason)

folder = os.path.join(lw, "resume")
for file in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
    name = file[:-3]
    if not file.endswith(".sh") or "\t" in name or "\n" in name:
        continue
    try:
        lines = open(os.path.join(folder, file)).read().splitlines()
    except (OSError, ValueError):
        skip(name, "its resume record does not read")
        continue
    if next((l[len("# server: "):] for l in lines if l.startswith("# server: ")), "playground") != server:
        continue
    if name in down:
        skip(name, "its roster row reads " + down[name])
        continue
    try:
        words = shlex.split(next(l for l in lines if l.startswith("exec ")))
    except StopIteration:
        skip(name, "its resume record has no exec line")
        continue
    except ValueError:
        skip(name, "its exec line does not parse")
        continue
    extras = words[6:]
    keys = extras[::2]
    if {"--ssh", "--remote-control"} & set(keys):
        skip(name, "it started as a probe with --ssh or --remote-control, so restore leaves it down")
        continue
    if (
        len(words) >= 6
        and words[1].endswith("/scripts/spawn.sh")
        and words[2:4] == ["resume", name]
        and len(extras) % 2 == 0
        and sorted(set(keys)) == sorted(keys)
        and set(keys) <= {"--account", "--effort", "--model", "--pr"}
        and not any("\t" in w or "\n" in w for w in words)
    ):
        # a checker's record names the PRs it served at its start, and its roster row the ones it serves now, which win
        pairs = [(k, v) for k, v in zip(extras[::2], extras[1::2]) if not (k == "--pr" and served.get(name)) and not (k == "--account" and claude_listed and v.lower() not in held)]
        pairs += [("--pr", served[name])] if served.get(name) else []
        print("run\t" + "\t".join(words[3:6] + [w for pair in pairs for w in pair]))
    else:
        skip(name, "its exec line is not a resume restore runs")
PY
  }
  lines=$(restore_list) || refuse "it cannot read the roster or the resume files"
  # The first dispatcher's record runs first, so the owner's dispatcher is back before any other resume takes the gate's room, then every other manager's line (role_of_kind's dispatcher and lead), then the rest in their order, so the managers are back before the workers.
  # A run line's kind is kind_of's; a skip line, which starts nothing and may number in the hundreds, takes its name's kind alone (kind_of_name), since kind_of reads the roster once a call.
  first=$(dispatcher_of 1)
  lead= ahead= rest=
  while IFS= read -r line; do
    name=${line#*$'\t'} name=${name%%$'\t'*}
    case "$line" in
      "run"$'\t'"$first"$'\t'*) lead+="$line"$'\n'; continue ;;
      "run"$'\t'*) kind=$(kind_of "$name") ;;
      *) kind=$(kind_of_name "$name") ;;
    esac
    case "$(role_of_kind "$kind")" in dispatcher | lead) ahead+="$line"$'\n' ;; *) rest+="$line"$'\n' ;; esac
  done <<<"$lines"
  lines="$lead$ahead$rest"
  # A resume that waits (restore_waits) comes back on a later restore, so it is progress, printed as waiting, and leaves the exit 0; any other miss fails the restore.
  failed=0
  while IFS=$'\t' read -r -a args; do
    case "${args[0]:-}" in
      skip) echo "skipped ${args[1]}: ${args[2]}" ;;
      run)
        args=("${args[@]:1}")
        [ "${#args[@]}" -ge 3 ] || continue
        # A checker always runs on models.checker and a start refuses any other model, so its resume drops the record's --model
        if [[ $(kind_of "${args[0]}") =~ ^(reviewer|tester)$ ]]; then
          kept=("${args[@]:0:3}")
          for ((i = 3; i + 1 < ${#args[@]}; i += 2)); do [ "${args[i]}" = --model ] || kept+=("${args[i]}" "${args[i + 1]}"); done
          args=("${kept[@]}")
        fi
        # A close can end a row after restore_list read the roster, so each resume reads the row again once it finds the session gone (SPAWN_RESTORING, below) and exits 4 on a down row.
        if said=$(SPAWN_RESTORING=1 bash "$0" resume "${args[@]}" 2>&1 </dev/null); then
          fell=$(grep -m1 'models\.claude no longer lists' <<<"$said") || fell=
          echo "restored ${args[0]}${fell:+: ${fell#spawn.sh: }}"
        else
          rc=$?
          said=$(tail -1 <<<"$said")
          said=${said#"spawn.sh refuses ${args[0]}: "}
          if [ "$rc" -eq 3 ]; then
            echo "skipped ${args[0]}: live"
          elif [ "$rc" -eq 4 ]; then
            echo "skipped ${args[0]}: $said"
          elif restore_waits "$said"; then
            echo "waiting ${args[0]}: $said"
          else
            failed=1
            echo "not restored ${args[0]}: $said"
          fi
        fi
        ;;
    esac
  done <<<"$lines"
  exit "$failed"
fi
# The pane spawn.sh opened for $NAME, by the label it set, on the server its resume record names, into $server and $panes: with WANT_SID the labelled pane whose claude runs that session, $stays counting the labelled panes it leaves, else the one labelled pane; each refusal ends on $unpinned and names $MODE.
labelled_pane() {
  [ -f "$RESUME_DIR/$NAME.sh" ] || refuse "it has no resume record ($RESUME_DIR/$NAME.sh), which spawn.sh writes when herdr runs a session it opened$unpinned"
  # A record with no server line is playground's, as restore reads it.
  server=$(sed -n 's/^# server: //p' "$RESUME_DIR/$NAME.sh" | head -1)
  server=${server:-playground}
  word "$server" || refuse "its resume record names its server $server, which is not a word"
  herdr_ready "$server"
  panes=$(hr pane list 2>/dev/null | python3 -I -c 'import json, sys
try:
    for pane in json.load(sys.stdin)["result"]["panes"]:
        if pane.get("label") == sys.argv[1]:
            print(pane["pane_id"])
except (ValueError, KeyError, TypeError):
    sys.exit(1)' "$NAME") || refuse "it cannot read the panes of the herdr server $server"
  count=$(grep -c . <<<"$panes" || true)
  [ "$count" -gt 0 ] || refuse "no pane on the herdr server $server carries the label $NAME, so spawn.sh opened none it can $MODE$unpinned"
  # With a session id, the labelled pane whose claude runs it: herdr's process-info names the claude's pid, and Claude Code's registry file for that pid names the session it runs, a resumed one's included.
  stays=0
  if [ -n "$WANT_SID" ]; then
    picked=
    for pane in $panes; do
      ran=$(hr pane process-info --pane "$pane" 2>/dev/null | python3 -I -c 'import json, os, sys
try:
    for proc in json.load(sys.stdin)["result"]["process_info"]["foreground_processes"]:
        if os.path.basename(str((proc.get("argv") or [""])[0])) == "claude":
            with open(os.path.join(sys.argv[1], str(int(proc["pid"])) + ".json")) as f:
                print(json.load(f).get("sessionId", ""))
            break
except (OSError, ValueError, KeyError, TypeError, AttributeError):
    pass' "$REGISTRY") || ran=
      [ "$ran" != "$WANT_SID" ] || picked+="$pane"$'\n'
    done
    [ -n "$picked" ] || refuse "no pane on the herdr server $server carrying the label $NAME runs session $WANT_SID"
    [ "$(grep -c . <<<"$picked")" -eq 1 ] || refuse "two panes on the herdr server $server carrying the label $NAME run session $WANT_SID"
    panes=${picked%$'\n'}
    stays=$((count - 1))
  else
    [ "$count" -eq 1 ] || refuse "$count panes on the herdr server $server carry the label $NAME, so it cannot tell which one spawn.sh opened$unpinned; name the session id of the one to $MODE"
  fi
}
# ssh to a peer as an --ssh start reaches it: its key alone, and no prompt, so a key that fails or an unknown host key stops the call; the peer's shell puts its own ~/.bun/bin on PATH, since ssh hands a command the system's alone, and PLAYGROUND_FROM_PEER tells its spawn.sh the call came from here.
PEER_SSH=(-i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes)
PEER_ENV='PATH="$HOME/.bun/bin:$PATH" PLAYGROUND_FROM_PEER=1'
# A worker started on a peer is read and closed by the peer's own spawn.sh, by the label it set there, over ssh by the handle its start kept: "<user@host> <key>" in $DATA/peers/<name>; a call from a peer's spawn.sh reads none, so it never hands on again.
peer_handle() {
  [ -z "${PLAYGROUND_FROM_PEER:-}" ] && [ -f "$DATA/peers/$NAME" ] || return 1
  read -r SSH_HOST SSH_KEY _ <"$DATA/peers/$NAME" || true
  [[ $SSH_HOST =~ ^[a-z_][a-z0-9_-]*@[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] && [[ $SSH_KEY == /* ]] ||
    refuse "its peer handle ($SHOWN/peers/$NAME) does not read as <user@host> <key>"
  PEER_SSH=(-i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes)
}
peer_call() { ssh "${PEER_SSH[@]}" "$SSH_HOST" "$PEER_ENV $(printf '%q ' "$MAIN/scripts/spawn.sh" "$MODE" "$NAME" ${WANT_SID:+"$WANT_SID"})" </dev/null; }
# A factory session reads a pane on a herdr server other than the default only here, since no-raw-spawn refuses a herdr call carrying HERDR_SOCKET_PATH: it finds the pane as close does and runs herdr's read alone there, on that server's own socket, writing nothing.
if [ "$MODE" = read ]; then
  NAME=${1:-read} WANT_SID=${2:-} unpinned=
  [ $# -ge 1 ] && [ $# -le 2 ] && [ -z "$CHECK$ACCOUNT$AUTOCOMPACT$BACKEND$CLAUDE_MODEL$EFFORT$HARNESS$LOCAL_PORT$MEMORY_DIR$MEMORY_OFF$PRIORITY$RESUME_BRIEF$RUNTIME$SIZE" ] || usage "read takes a session's name, and its session id to pick one of two panes under the name"
  word "$NAME" || refuse "a name is lowercase words joined by hyphens"
  [ -z "$WANT_SID" ] || [[ $WANT_SID =~ ^[0-9a-f-]{36}$ ]] || refuse "$WANT_SID is not a session id"
  if peer_handle; then
    peer_call || refuse "$SSH_HOST's spawn.sh could not read it, or ssh could not reach it"
    exit 0
  fi
  labelled_pane
  hr pane read "$panes" --source recent-unwrapped --lines 200 || refuse "herdr could not read pane $panes on $server"
  exit 0
fi
# A factory session closes a herdr session's pane only here, since the no-raw-spawn hook refuses herdr's own pane close: herdr's socket has no access control. It closes only a pane spawn.sh opened, by the label it set, on the server the session's resume record names, and ends the session's roster row just before the pane closes, a parked row left parked with its hold (putting its status back when herdr refuses the close), so a restore that finds the session gone reads ended, keeping its time and the row's status in $DATA/closes/<name> for the load gate (JUST_CLOSED) and leaving the pins and the record as they are, so a resume, which sets the row back to starting, can reopen it; a pin a stopped start left unwritten, it writes before the close.
if [ "$MODE" = close ]; then
  NAME=${1:-close} WANT_SID=${2:-}
  [ $# -ge 1 ] && [ $# -le 2 ] && [ -z "$CHECK$ACCOUNT$AUTOCOMPACT$BACKEND$CLAUDE_MODEL$EFFORT$HARNESS$LOCAL_PORT$MEMORY_DIR$MEMORY_OFF$PRIORITY$RESUME_BRIEF$RUNTIME$SIZE" ] || usage "close takes a session's name, and its session id to pick one of two panes under the name"
  word "$NAME" || refuse "a name is lowercase words joined by hyphens"
  [ -z "$WANT_SID" ] || [[ $WANT_SID =~ ^[0-9a-f-]{36}$ ]] || refuse "$WANT_SID is not a session id"
  # A peer's worker: its row here ends unless it reads parked, and its handle goes, once the peer's spawn.sh has closed its pane by the label it set there, or finds none under it, as when the session ended there first; a close by session id leaves both, as one here does.
  if peer_handle; then
    { peer_err=$(peer_call 2>&1 >&3 3>&-); } 3>&1 && closed=1 || closed=
    [ -z "$peer_err" ] || printf '%s\n' "$peer_err" >&2
    if [ -z "$closed" ]; then
      [ -z "$WANT_SID" ] && grep -qE "refuses $NAME: no pane on the herdr server [a-z0-9-]+ carries the label $NAME," <<<"$peer_err" ||
        refuse "$SSH_HOST's spawn.sh did not close it, or ssh could not reach it, so its row here stays as it is"
      echo "spawn.sh: $NAME has no pane on $SSH_HOST, so it has ended there; its row here ends too, unless it reads parked"
    fi
    [ -z "$WANT_SID" ] || exit 0
    [ "$(roster_field "$NAME" status)" = parked ] || rostered=$(env $UNSET "$BUN" "$ROSTER" set "$NAME" status=ended 2>&1 >/dev/null) ||
      echo "spawn.sh: $NAME closed on $SSH_HOST, but its roster write here failed (${rostered:-no answer}); record it with $BUN $ROSTER set $NAME status=ended" >&2
    rm -f -- "$DATA/peers/$NAME"
    exit 0
  fi
  # A start stopped after herdr ran the session but before its pin landed leaves its record and its pane, so an absent pin passes on to them, and their refusals name it.
  unpinned=
  if [ ! -e "$DATA/runtimes/$NAME" ]; then
    unpinned=", and it has no runtime pin ($SHOWN/runtimes/$NAME)"
  elif [ "$(cat "$DATA/runtimes/$NAME" 2>/dev/null)" != herdr ]; then
    refuse "its runtime pin ($SHOWN/runtimes/$NAME) does not read herdr, so spawn.sh did not open it in herdr"
  fi
  labelled_pane
  # herdr sets HERDR_PANE_ID and HERDR_SESSION in every pane, and a pane id is unique on its own server alone.
  [ "$panes" != "${HERDR_PANE_ID:-}" ] || [ "${HERDR_SESSION:-$server}" != "$server" ] ||
    refuse "pane $panes is your own; a session ends itself with /exit"
  # its model lease goes back with its pane (PG-4095)
  [ ! -e "$DATA/ops/leases.json" ] || env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/leases/cli.ts" --file "$DATA/ops/leases.json" release --holder "$NAME" < /dev/null > /dev/null 2>&1 || :
  [ -z "$unpinned" ] || { mkdir -p "$DATA/runtimes" && printf 'herdr\n' > "$DATA/runtimes/$NAME"; } 2>/dev/null ||
    refuse "it cannot write its runtime pin ($SHOWN/runtimes/$NAME)"
  # The row reads ended before the pane closes, a parked one staying parked, which restore leaves down too, so a restore's resume that finds the session gone reads ended too and leaves it down; a close herdr refuses puts the row's status back.
  # A parked row stays parked with its hold, which restore leaves down on its own, so a close writes nothing to it.
  was=$(roster_field "$NAME" status)
  # A pane under the name that stays runs the session the row and its close time belong to, so a close by id leaves both alone.
  ended=1 rostered=
  if [ "$stays" -gt 0 ]; then
    was=
  else
    [ "$was" = parked ] || rostered=$(env $UNSET "$BUN" "$ROSTER" set "$NAME" status=ended 2>&1 >/dev/null) || ended=
  fi
  if ! said=$(hr pane close "$panes" 2>&1 >/dev/null | tr -s '\n' ' '); then
    said=${said% }
    if [ -n "$ended" ] && [ -n "$was" ] && [ "$was" != parked ] && ! rostered=$(env $UNSET "$BUN" "$ROSTER" set "$NAME" "status=$was" 2>&1 >/dev/null); then
      [ -n "$rostered" ] && echo "roster.ts says: $rostered" >&2
      echo "spawn.sh: $NAME's row reads ended, but its pane stays open; put it back with $BUN $ROSTER set $NAME status=$was" >&2
    fi
    refuse "herdr would not close pane $panes (${said:-no answer from herdr})"
  fi
  echo "closed $NAME (pane $panes on $server)"
  # The close keeps its time and the row's status before it ended it, for a just-closed resume's pass (JUST_CLOSED, below).
  [ "$stays" -gt 0 ] || { mkdir -p "$DATA/closes" && echo "$(date -u +%s) $(date -u +%FT%TZ) ${was:-none}" > "$DATA/closes/$NAME"; } 2>/dev/null || true
  if [ -z "$ended" ]; then
    [ -n "$rostered" ] && echo "roster.ts says: $rostered" >&2
    echo "spawn.sh: $NAME closed, but its roster write failed; record it with $BUN $ROSTER set $NAME status=ended, adding task=<what it does> for a name the roster lacks, and kind=<kind> when that name gives none" >&2
  fi
  exit 0
fi
# The session running spawn.sh, by Claude's registry entry for CLAUDE_PID; nothing when it reads none.
spawner() {
  [[ ${CLAUDE_PID:-} =~ ^[0-9]+$ ]] || return 0
  python3 -I -c 'import json, sys
try:
    name = json.load(open(sys.argv[1])).get("name")
    print(name if isinstance(name, str) else "")
except Exception:
    pass' "$REGISTRY/$CLAUDE_PID.json"
}
# A manager's column names it once, read as the long form: a lead reports to the first dispatcher, and the first dispatcher is briefed by the session running spawn.sh, its name read from Claude's registry entry for CLAUDE_PID.
if [ "$MODE" = column ] && [ $# -eq 3 ]; then
  NAME=$1
  if [ "$(kind_of "$NAME")" = dispatcher ] && [ "$NAME" != "$(dispatcher_of 2)" ] && ! second_dispatcher "$NAME"; then
    by=$(spawner)
    word "$by" || refuse "it reads no session running spawn.sh (CLAUDE_PID's entry in $REGISTRY) to brief $NAME: name it, column dispatcher $NAME <the lead that briefs it> <pane> <brief>"
    set -- dispatcher "$NAME" "$by" "$2" "$3"
  else
    kind=$(kind_of "$NAME")
    { [[ $kind =~ ^(dispatcher|optimizer)$ ]] || { [ "$(role_of_kind "$kind")" = lead ] && [[ ! $kind =~ ^(builder|ops|planner)$ ]]; }; } && refuse "$NAME opens in a workspace of its own: spawn.sh manager $NAME <brief>"
    [[ $(kind_of "$NAME") =~ ^(builder|ops|planner)$ ]] ||
      refuse "$NAME is no manager: column <manager> <pane> <brief> takes a lead or the first dispatcher, and column <reviewer|tester|probe|lead|dispatcher> <name> <reports-to> <pane> <brief> takes the rest"
    set -- lead "$NAME" "$(dispatcher_of 1)" "$2" "$3"
  fi
fi
# Every start opens in herdr.
[ "$MODE" = resume ] || RUNTIME=herdr
SURFACE=
# The first dispatcher, started by manager, works with the owner and reports to no session.
FIRST=
case "$MODE" in
  worker | runner)
    [ $# -eq 2 ] || usage
    NAME=$1 BRIEF=$2
    ROLE=$MODE KIND=$MODE
    if [ -n "$REPORTS_TO" ]; then
      TO=$REPORTS_TO
      word "$TO" || refuse "it reports to a session name, not $TO"
    else
      # a worker reports to the manager whose session ran the start, else to the builder's seat
      [ "$ROLE" = worker ] && by=$(spawner) && word "$by" && [[ $(kind_of "$by") =~ ^(builder|ops|planner|orchestrator)$ ]] || by=
      if [ -n "$by" ]; then TO=$by; elif [ "$ROLE" = runner ]; then TO=$(manager_of ops); else TO=$(manager_of builder); fi
      word "$TO" || refuse "roster.ts who gave $TO, not a session name"
    fi
    DIR=$REPO
    # A worker started on a peer (--ssh) runs in a folder there, which the peer's own spawn.sh checks.
    if [ -n "$IN_DIR" ] && [ -z "$SSH_HOST" ]; then
      [ -d "$IN_DIR" ] || refuse "--in names no folder: $IN_DIR"
      trusted_root "$IN_DIR" || refuse "--in $IN_DIR is outside $(code_root) and each folder of an org ext.links guards, so Claude's trust prompt there is the owner's to answer"
      DIR=$(cd -P "$IN_DIR" && pwd -P)
    fi
    # A building worker starts in a worktree of its own, never the main checkout every installed skill follows, and that worktree holds the .env pre-commit's env-keys step needs (the dev skill's Start); a --sandbox start with no --in gets its own worktree below.
    if [ "$ROLE" = worker ] && [ -z "$READS_ONLY" ] && [ -z "$SSH_HOST" ]; then
      main=$(cd -P "${PLAYGROUND_REPO:-$MAIN}" 2>/dev/null && pwd -P) || main=${PLAYGROUND_REPO:-$MAIN}
      tree="$main/.claude/worktrees/<branch>"
      make_env() { echo "bun --no-env-file -e 'require(\"$main/api/hono/src/lib/dev/first-env.ts\").firstEnv(\"$1\")'"; }
      [ "$DIR" != "$main" ] || { [ -n "$SANDBOX_ARG" ] && [ -z "$IN_DIR" ]; } ||
        refuse "$DIR is the main checkout, which every installed skill follows, so a building worker starts in a worktree of its own: git -C $main fetch origin canary && git -C $main worktree add --no-track $tree -b <branch> origin/canary, then $(make_env "$tree"), then start it with --in $tree; a worker that only reads starts with --reads-only"
      git_of() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null; }
      if [[ $DIR == "$main/.claude/worktrees/"* ]] && [ ! -e "$DIR/.env" ] && theirs=$(git_of "$DIR") && ours=$(git_of "$main") && [ "$theirs" != "$ours" ]; then
        refuse "$DIR is a clone of another repo, and a worker on one starts in a Playground worktree of its own that holds an .env, the clone beside it (playbook's SPAWN.md): git -C $main fetch origin canary && git -C $main worktree add --no-track $tree -b <branch> origin/canary, then $(make_env "$tree"), then start it with --in $tree and name the clone in its brief"
      fi
      [[ $DIR != "$main/.claude/worktrees/"* ]] || [ -e "$DIR/.env" ] ||
        refuse "$DIR has no .env, which pre-commit's env-keys step needs at the worker's first commit: start one by the dev skill's Start, $(make_env "$DIR"), then start it again"
    fi
    ;;
  column)
    [ $# -eq 5 ] || usage
    ROLE=$1 NAME=$2 TO=$3 SURFACE=$4 BRIEF=$5
    case "$ROLE" in
      reviewer | tester | probe) ;;
      lead) kind=$(kind_of "$NAME"); [[ $kind =~ ^(builder|ops|planner)$ ]] || { [ "$(role_of_kind "$kind")" = lead ] && refuse "$NAME opens in a workspace of its own: spawn.sh manager $NAME <brief>"; } || refuse "a lead is a builder, ops or planner by its roster kind, else by its sessions.names name; give a new name its kind first: roster.ts set <name> kind=<kind> task=<what it does>" ;;
      dispatcher)
        ROLE=dispatcher
        [ "$(kind_of "$NAME")" = dispatcher ] || refuse "the dispatcher is an <id>-dispatcher, or sessions.names' dispatcher"
        { [ "$NAME" != "$(dispatcher_of 2)" ] && ! second_dispatcher "$NAME"; } || refuse "$NAME holds the second dispatcher's slot, so it opens in a workspace of its own: spawn.sh manager $NAME <brief>"
        ;;
      *) refuse "a column is a reviewer, tester, probe, lead or dispatcher, not $ROLE" ;;
    esac
    KIND=$ROLE
    [[ $ROLE =~ ^(dispatcher|lead)$ ]] && KIND=$(kind_of "$NAME")
    word "$TO" || refuse "it reports to a session name, not $TO"
    [[ $SURFACE =~ ^w[0-9A-Za-z]+:p[0-9A-Za-z]+$ ]] || refuse "$SURFACE is not a herdr pane id (w1:p2): a column in herdr opens beside a pane, its spawner's own being \$HERDR_PANE_ID"
    ;;
  probe)
    [ $# -eq 3 ] || usage
    ROLE=probe KIND=probe NAME=$1 TO=$2 BRIEF=$3
    word "$TO" || refuse "it reports to a session name, not $TO"
    DIR=$REPO
    ;;
  manager)
    [ $# -eq 2 ] || usage
    NAME=$1 BRIEF=$2
    # the first dispatcher works with the owner, the second answers to the first (Alpha), and the optimizer reports to it as a lead does
    case "$(kind_of "$NAME")" in
      dispatcher) ROLE=dispatcher KIND=dispatcher TO=$(dispatcher_of 1) ;;
      optimizer) ROLE=lead KIND=optimizer TO=$(dispatcher_of 1) ;;
      builder | ops | planner) ROLE=lead KIND=$(kind_of "$NAME") TO=$(dispatcher_of 1) ;;
      *)
        # An orchestrator: any other manager kind the roster gives the name, reporting to the session its row names.
        KIND=$(kind_of "$NAME") TO=$(roster_field "$NAME" reportsTo) ROLE=lead
        [ "$(role_of_kind "$KIND")" = lead ] || refuse "a manager in a workspace of its own is the first dispatcher (sessions.names' dispatcher), the second (an <id>-dispatcher, or sessions.names' dispatcher with -2), the optimizer, the builder, ops or the planner, or an orchestrator, a name the roster gives a manager kind ($MANAGER_KINDS) and a session to report to; give a new name both first: roster.ts set <name> kind=<kind> reportsTo=<session> task=<what it does>"
        word "$TO" || refuse "$NAME is an orchestrator of the $KIND kind, and its roster row names no session it reports to: roster.ts set $NAME reportsTo=<session>"
        ;;
    esac
    [ "$KIND" = dispatcher ] && first_dispatcher "$NAME" && FIRST=1 TO=
    DIR="${PLAYGROUND_REPO:-$MAIN}/.claude/worktrees/leads"
    # A fresh checkout has no leads worktree until its first manager start cuts one as branch leads from origin's copy of the branch the checkout was cloned on, tracking it: canary only for a checkout cloned on canary on purpose, else main, so a public install's managers run what it shipped. A branch of its own, since the checkout holds its branch already, and a manager's bare git calls land in its own tree, never the main checkout.
    CUT=
    if [ ! -e "$DIR" ]; then
      base=main
      [ "$(git -C "${PLAYGROUND_REPO:-$MAIN}" symbolic-ref -q --short HEAD 2>/dev/null)" = canary ] && base=canary
      made=$(git -C "${PLAYGROUND_REPO:-$MAIN}" worktree add -q --track -B leads "$DIR" "origin/$base" 2>&1) || refuse "git worktree add $DIR origin/$base failed, so there is no leads worktree to open in: ${made%%$'\n'*}"
      CUT=1
    fi
    [ -d "$DIR" ] || refuse "$DIR is not a folder"
    # Its install follows until one has exited 0, which leaves node_modules/.playground-installed, since a failed install leaves a partial node_modules and a manager runs bun run from it; a failed install moves only this start's cut to the trash for the next start to cut again, and keeps any other leads worktree, which may hold work, for the next start's install.
    if [ ! -e "$DIR/node_modules/.playground-installed" ]; then
      made=$(bash "$REPO/scripts/ops/run-slot.sh" "$NAME" -- "$BUN" install --frozen-lockfile --ignore-scripts --cwd "$DIR" 2>&1) || { [ -n "${CUT:-}" ] || refuse "bun install in the leads worktree $DIR failed, and this start did not cut it, so it stays for the next start's install: ${made##*$'\n'}"; gone=$("$BUN" --no-env-file "$REPO/packages/scripts/src/playground/cli.ts" rm --worktree "$DIR" --reason "its install failed" 2>&1) || refuse "bun install in the new leads worktree $DIR failed (${made##*$'\n'}), and playground rm --worktree refused to move it, so it stays: ${gone##*$'\n'}"; refuse "bun install in the new leads worktree $DIR failed, so it is moved to the trash for the next start to cut again: ${made##*$'\n'}"; }
      mkdir -p "$DIR/node_modules" && : > "$DIR/node_modules/.playground-installed"
    fi
    ;;
  resume)
    [ $# -ge 2 ] && [ $# -le 3 ] || usage
    [ -z "$TITLE_ARG" ] || usage "--title is for a worker's or a checker's start, not a resume"
    NAME=$1 DIR=$2 SESSION=${3:-$1} BRIEF=$RESUME_BRIEF
    # A probe started with --ssh or --remote-control comes back only as a new probe start, since a resume would run it here without them and write its record afresh.
    grep -qE '^exec .* --(ssh|remote-control) ' "$RESUME_DIR/$NAME.sh" 2>/dev/null &&
      refuse "it started as a probe with --ssh or --remote-control, which a resume would drop: start it again with spawn.sh probe"
    # A row marked done, or ended with an endReason (an auto-end's), stays down unless --force, since an account move's resume once brought back a tester whose PR had merged; a plain close records no reason, so a close then a resume passes, and restore's own resume reads the row below.
    if [ -z "$FORCE" ] && [ -z "${SPAWN_RESTORING:-}" ]; then
      row_status=$(roster_field "$NAME" status) end_reason=$(roster_field "$NAME" endReason)
      if [ "$row_status" = done ] || { [ "$row_status" = ended ] && [ -n "$end_reason" ]; }; then
        refuse "its roster row reads $row_status (endReason ${end_reason:-none}), so it stays down: add --force to bring it back on purpose"
      fi
    fi
    KIND=$(kind_of "$NAME")
    ROLE=$(role_of_kind "$KIND")
    [ -n "$ROLE" ] || refuse "$NAME is not a factory session's name, and the roster gives it no kind"
    [ "$KIND" = dispatcher ] && first_dispatcher "$NAME" && FIRST=1
    # A checker whose roster row names an ended worker is ended again by the checker reaper unless a live worker serves one of its open PRs (checker-worker-gone; the rule: scripts/ops/README.md's optimizer/ entry), so its row moves to the worker it now serves before it comes back.
    if [[ $ROLE =~ ^(reviewer|tester)$ ]]; then
      serves=$(roster_field "$NAME" worker)
      [ -z "$serves" ] || [ "$(roster_field "$serves" status)" != ended ] ||
        refuse "its roster row names $serves as its worker, which has ended, so the checker reaper ends it again unless a live worker serves one of its open PRs: point it at the worker it serves first, with bun scripts/roster.ts assign $NAME \"<title>\" review worker=<live worker> pr=<url>, or, when it serves none, end its row with bun scripts/roster.ts set $NAME status=ended"
    fi
    # macOS guards the Desktop folder, so a new pane there fails until Full Disk Access is granted again after each update: a folder there resumes in the same tree under the code root, and in place where the code root is on the Desktop itself.
    desktop="$HOME/Desktop/" # the folder the factory left
    off_desktop() { local rest=${1#"$desktop"} root; root=$(code_root); [[ $1 == "$desktop"* && -d $root && $root/ != "$desktop"* ]] && echo "$root/${rest#"$(basename "$root")"/}" || echo "$1"; }
    [[ $DIR != "$desktop"* ]] || FROM=$DIR DIR=$(off_desktop "$DIR")
    # With no id, the id the session's resume record names, since every herdr start writes it; Claude's --resume <name> opens its picker once two sessions in the folder share the name, and nobody answers it.
    if [ $# -eq 2 ]; then
      rec_id=$(sed -n '/^exec /p' "$RESUME_DIR/$NAME.sh" 2>/dev/null | grep -oE '(^| )[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}( |$)' | head -1 | tr -d ' ') || rec_id=
      [ -z "$rec_id" ] || SESSION=$rec_id
    fi
    [[ $SESSION == "$NAME" || $SESSION =~ ^[0-9a-f-]{36}$ ]] || refuse "$SESSION is not a session id"
    # The session's transcripts, whose newest line names the folder it ran in and its branch, so a refusal names the way back.
    # The newest copy is the one the session last wrote, since a Desktop move leaves the old project's copy behind; a folder it names there reads as its twin.
    found= ran= branch= t=
    if [[ $SESSION =~ ^[0-9a-f-]{36}$ ]]; then
      t=$(ls -t "$PROJECTS"/*/"$SESSION.jsonl" 2>/dev/null | head -1) || true
      [ -z "$t" ] || found=1
    fi
    # EnterWorktree moves a session's transcript to the worktree's project folder while its record still names the main checkout, so it resumes in that worktree, found by folder name alone among the ones git lists, unless another live session runs there.
    trees=
    if [ -n "$t" ] && [ "$(cd -P "$DIR" 2>/dev/null && pwd -P)" = "$MAIN" ] && [ "$(dirname "$t")" != "$(project_of "$MAIN")" ]; then
      trees=$(git -C "$MAIN" worktree list --porcelain | sed -n 's/^worktree //p') || trees=
      while IFS= read -r entered; do
        [[ $entered == "$MAIN/.claude/worktrees/"* && -d $entered && $(project_of "$entered") == "$(dirname "$t")" ]] || continue
        other=$(live_holders "$NAME" "$entered") || refuse "it cannot read the live sessions in $REGISTRY"
        [ -z "$other" ] || refuse "its transcript moved to the worktree $entered, where $(cut -f 5 <<<"$other" | paste -sd , -) runs now, so a resume there would put two sessions in one worktree: close that one first, then resume $NAME again"
        echo "spawn.sh: $NAME resumes in $entered, the worktree its transcript moved to, not in the main checkout" >&2
        DIR=$entered
        break
      done <<<"$trees"
    fi
    # Only a refusal reads the whole transcript, since a long one takes seconds and herdr gives up on a restore at 10s.
    trail() {
      if [ -n "$found" ]; then
        ran=$(LC_ALL=C sed -n 's/.*"cwd":"\([^"]*\)".*/\1/p' "$t" | tail -1)
        [ -z "$ran" ] || ran=$(off_desktop "$ran")
        branch=$(LC_ALL=C sed -n 's/.*"gitBranch":"\([^"]*\)".*/\1/p' "$t" | tail -1)
      fi
      branch=${branch:-$(roster_field "$NAME" branch)}
    }
    # Only a worktree of this checkout comes back with git -C $MAIN worktree add; a folder in another repo is named with its branch alone.
    way_back() {
      if [[ $1 == "$MAIN/.claude/worktrees/"* ]]; then
        echo "bring the worktree back with git -C $MAIN worktree add $1 ${branch:-<branch>}, then resume it there"
      else
        echo "bring it back${branch:+ on $branch}, then resume it there"
      fi
    }
    [ -d "$DIR" ] || { trail; refuse "$DIR is not a folder${branch:+, and its branch is $branch}: $(way_back "$DIR")"; }
    # A building worker, one whose roster row names a branch, resumes in a worktree of the main checkout only on that branch, since a worker sent to a new worktree drifts back to its start folder at each resume; one that started in the main checkout itself resumes there with a warning until it ends, and a folder outside the main checkout, an org's, resumes as it is, as does a worktree on no branch, mid-rebase or detached.
    want=
    [ "$ROLE" = worker ] && want=$(roster_field "$NAME" branch)
    if [ -n "$want" ]; then
      main=$(cd -P "${PLAYGROUND_REPO:-$MAIN}" 2>/dev/null && pwd -P) || main=${PLAYGROUND_REPO:-$MAIN}
      real=$(cd -P "$DIR" && pwd -P)
      fresh="spawn.sh worker $NAME <brief> --title \"<title>\" --account <email> --in $main/.claude/worktrees/<branch>"
      if [ "$real" = "$main" ]; then
        echo "spawn.sh: $NAME resumes in the main checkout $main, where a building worker starts no more; at its next stop start it afresh in its own worktree: $fresh" >&2
      elif [[ $real == "$main/.claude/worktrees/"* ]]; then
        have=$(git -C "$real" branch --show-current 2>/dev/null) || have=
        [ -z "$have" ] || [ "$have" = "$want" ] ||
          refuse "$DIR is on $have, and $NAME's roster row names $want, so a resume there works on the wrong branch: start it afresh in its own worktree, $fresh"
      fi
    fi
    # The main rule keeps every session from building or committing in the main checkout, so a session that ran elsewhere never moves into it; one that started there, as spawn.sh worker started every worker before a building worker took a worktree of its own, keeps resuming there.
    if [ -n "$found" ] && [ "$(cd -P "$DIR" && pwd -P)" = "$MAIN" ]; then
      started=
      for home_dir in "$MAIN" ${FROM:+"$FROM"}; do
        [ -e "$(project_of "$home_dir")/$SESSION.jsonl" ] && started=1
      done
      if [ -z "$started" ]; then
        trail
        back="resume it in ${ran:-the folder it ran in}"
        if [ -n "$ran" ] && [ ! -d "$ran" ]; then
          back=$(way_back "$ran")
        elif [ -n "$trees" ] && [ "$(dirname "$ran")" = "$MAIN/.claude/worktrees" ] && ! grep -qxF -- "$ran" <<<"$trees"; then
          back+=", which git lists as no worktree of this checkout"
        fi
        refuse "$DIR is the main checkout, and $NAME ran in ${ran:-another folder}: $back"
      fi
    fi
    # With no id on the command or the record, the folder's project folder, whose transcripts the name check reads once the capacity gate has read as --check does (below).
    [ "$SESSION" != "$NAME" ] || NAME_PROJECT=$(project_of "$(cd -P "$DIR" && pwd -P)")
    ;;
  *) NAME=${MODE:-session}; usage ;;
esac
[ -z "$SANDBOX_ARG" ] || [[ $ROLE =~ ^(worker|reviewer|probe)$ ]] || usage "$SANDBOX_ONLY, not a $ROLE's"
[ -z "$AUTOCOMPACT" ] || [[ $ROLE =~ ^(worker|reviewer|tester)$ ]] || usage "--autocompact is for a worker, a reviewer or a tester, not a $ROLE"
# A worker's brief carries one Class: line, which picks its model and effort, read before the login pick since local takes none; --model and --effort win, as --backend does over local, and GLM and the local model keep their own. A brief that is no file is refused below, and an --ssh worker's class is applied by the peer's spawn.sh.
if [ "$MODE" = worker ]; then
  brief=${BRIEF#"$DATA/"}
  brief=$DATA/${brief#"$SHOWN/"}
  if [ -f "$brief" ]; then
    line=$(grep -E '^Class: (local|(opus|sonnet|haiku)( (low|medium|high|xhigh|max))?) *$' "$brief" || true)
    [ -n "$line" ] && [[ $line != *$'\n'* ]] || refuse "$BRIEF needs one Class: line: opus, sonnet, haiku or local, as \"Class: sonnet\", with an effort after opus, sonnet or haiku for another than the class's own"
    read -r _ class level <<<"$line"
    # opus names no model, so it runs on models.default, Opus unless configured; sonnet and haiku take the first claude-<class> model models.claude lists.
    model=
    case "$class" in
      opus) level=${level:-high} ;;
      sonnet | haiku)
        [ "$class" = sonnet ] || level=${level:-medium}
        level=${level:-high}
        model=$(printf '%s\n' $CLAUDE_MODELS | grep -m1 "^claude-$class-" || true)
        [ -n "$model" ] || refuse "$BRIEF names Class: $class, and models.claude lists no claude-$class model: list one, or name another class"
        ;;
    esac
    if [ -z "$SSH_HOST" ]; then
      [ "$class" != local ] || [ -n "$BACKEND$CLAUDE_MODEL" ] || BACKEND=local
      # An explicit GLM or local backend keeps its own model and effort over a Claude class.
      if [ "$class" = local ] || [[ ! $BACKEND =~ ^(glm|local)$ ]]; then
        [ -z "$model" ] || CLAUDE_MODEL=${CLAUDE_MODEL:-$model}
        EFFORT=${EFFORT:-$level}
      fi
    fi
  fi
fi
# The workers' side ops-session-resume last wrote to sides.json, under 10 minutes old (SIDES_MAX_MS in its sides.ts), which the usage gate's pick takes first for a Claude start with no --account whose kind usage.pinnedKinds does not name.
WORKERS_SIDE=
if [ -z "$ACCOUNT" ] && [[ ! $BACKEND =~ ^(glm|local)$ ]] && [[ " $PINNED_KINDS " != *" $KIND "* ]]; then
  WORKERS_SIDE=$(python3 -I -c 'import datetime as dt, json, sys
sides = json.load(open(sys.argv[1]))
at = dt.datetime.fromisoformat(sides["at"].replace("Z", "+00:00"))
if (dt.datetime.now(dt.timezone.utc) - at).total_seconds() < 600 and isinstance(sides.get("workers"), str):
    print(sides["workers"])' "$DATA/ops/session-resume/sides.json" 2>/dev/null) || WORKERS_SIDE=
fi
# A worker or checker names its login while usage.accounts lists a Claude row (a worker on a peer by that machine's own list, its spawn.sh's check), since a bare start takes the first listed login with room and cannot follow which login takes which work, unless a fresh sides.json names the workers' side; a fresh install lists none, so its bare start stays on this machine's own login.
if [ -z "$ACCOUNT" ] && [ -z "$WORKERS_SIDE" ] && [ -z "$SSH_HOST" ] && [ "$MODE" != resume ] && [[ ! $BACKEND =~ ^(glm|local)$ ]] && [[ $ROLE =~ ^(worker|reviewer|tester)$ ]]; then
  ORDER=$(python3 -I -c 'import datetime as dt, json, sys
now = dt.datetime.now(dt.timezone.utc)
def named(row):
    until = row.get("parkedUntil")
    try:
        parked = isinstance(until, str) and dt.datetime.fromisoformat(until.replace("Z", "+00:00")) > now
    except ValueError:
        parked = False
    return row["email"] + (" (parked until " + until + ")" if parked else "")
rows = [r for r in json.loads(sys.argv[1]) if isinstance(r, dict) and r.get("provider", "claude") == "claude" and isinstance(r.get("email"), str)]
print(", ".join(named(r) for r in rows))' "${USAGE_ACCOUNTS:-[]}") || refuse "it cannot read usage.accounts to check that a $ROLE names its login"
  [ -z "$ORDER" ] || refuse "a $ROLE names its login with --account <email>, since a bare start's pick cannot follow which login takes which work: usage.accounts lists $ORDER"
fi
word "$NAME" || refuse "a name is lowercase words joined by hyphens"
# A new name gives its kind, since a reader of the name alone would show and place it as another; a lead or manager may take its kind from the roster instead, and a resume keeps the name it has.
NAMED=$(kind_of_name "$NAME")
[ "$MODE" = resume ] || [ -z "$NAMED" ] || [ "$NAMED" = "$KIND" ] || refuse "$NAME reads as a $NAMED, not a $KIND: bun run name $KIND gives one"
[ "$MODE" = resume ] || [ -n "$NAMED" ] || [[ $ROLE =~ ^(dispatcher|lead)$ ]] || refuse "$NAME gives no kind: bun run name $KIND gives one"
[ -z "$RESUME_BRIEF" ] || [ "$MODE" = resume ] || refuse "--brief is for resume; a $MODE takes its brief as a word"
# A worker or checker starts with a plain title the sidebar reads it by, never its first ask: a worker's from --title, a checker's from --title, the one its row holds, or "Review: " or "Test: " before its worker's.
if [ -n "$TITLE_ARG" ]; then
  [ "$MODE" = worker ] || { [ "$MODE" = column ] && [[ $ROLE =~ ^(reviewer|tester)$ ]]; } || usage "--title is for a worker or a reviewer's or tester's column, not ${MODE:-no mode}"
  [ ${#TITLE_ARG} -le 40 ] || refuse "--title is at most 40 characters, and \"$TITLE_ARG\" has ${#TITLE_ARG}"
fi
if [ "$MODE" = worker ] && [ -z "$TITLE_ARG" ]; then
  refuse "a worker starts with a plain title of up to 40 characters saying what it does: --title \"<title>\""
elif [ "$MODE" = column ] && [[ $ROLE =~ ^(reviewer|tester)$ ]] && [ -z "$TITLE_ARG" ] && [ -z "$(roster_field "$NAME" title)" ]; then
  of=$(roster_field "$TO" title)
  [ -n "$of" ] || refuse "a $ROLE starts with a title: set its worker's (roster.ts set $TO title=<title>), or pass --title \"Review: <its title>\""
  if [ "$ROLE" = reviewer ]; then TITLE_ARG="Review: $of"; else TITLE_ARG="Test: $of"; fi
fi
[ -z "$PR_ARG" ] || [[ $ROLE =~ ^(reviewer|tester)$ ]] || usage "--pr is for a reviewer's or tester's start, not a $ROLE's"
# A checker's row names the pull request or extension item it serves, which no-outside-pr-code reads at its first tool call (a row naming no pull request holds it in read mode) and auto-end reads to end it (an ended row's are the PRs it last served), so every reviewer or tester start names one.
[[ ! $ROLE =~ ^(reviewer|tester)$ ]] || [[ ,$PR_ARG, =~ ,(#?[1-9][0-9]*|https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*|$ITEM_FORM), ]] ||
  refuse "a $ROLE starts with --pr <pull url>, the pull request it serves now, by its URL or its number, or the extension item it scores as <scope>/<kind>/<key>, which its roster row records before its pane opens; an issue's URL alone leaves the row with no pr, so open the PR as a draft first"
if [ "$MODE" != resume ] || [ -n "$BRIEF" ]; then
  # The brief's path under ~/.playground names the same file as its bare name.
  BRIEF=${BRIEF#"$DATA/"}
  BRIEF=${BRIEF#"$SHOWN/"}
  { [[ $BRIEF =~ ^[A-Za-z0-9._-][A-Za-z0-9._/-]*$ ]] && [[ /$BRIEF/ != */../* ]]; } || refuse "a brief is a file name under $SHOWN"
  # Only the file's name reaches the prompt, so a session reads the file itself.
  [ -f "$DATA/$BRIEF" ] || refuse "$SHOWN/$BRIEF is not a file"
  # A brief filled from its role's template (new-reviewer.md for a reviewer) keeps none of that template's slots, so a session never starts on a bare slot, while a brief's prose about another role's slot is left alone.
  template="$REPO/scripts/briefs/new-${ROLE:-}.md"
  slots=$([ ! -f "$template" ] || grep -oE '__[A-Z0-9]+__' "$template" | sort -u || true)
  left=$([ -z "$slots" ] || grep -oE '__[A-Z0-9]+__' "$DATA/$BRIEF" | sort -u | grep -Fx -f <(printf '%s\n' "$slots") | paste -sd ' ' - || true)
  [ -z "$left" ] || refuse "$SHOWN/$BRIEF still holds the slot $left: fill each one, read the brief back, then run spawn.sh again (playbook's SESSIONS.md, the fill rule)"
fi
# A worker started with --ssh runs on that peer, started there by the peer's own spawn.sh, so the peer's capacity gate, run-slot and pinned herdr hold it, and its reviewer and tester start there too: the brief is copied into the peer's data folder under the same name, then the peer's spawn.sh, at this main checkout's path as an --ssh probe's checkout is, takes the same words less --ssh and --key, --reports-to naming the session here it reports to, and PLAYGROUND_FROM_PEER, so its prompt reports through playground send; once the peer starts it, this machine's row names the peer (machine=), and $SHOWN/peers/<name> keeps the handle close and read reach it by.
if [ "$MODE" = worker ] && [ -n "$SSH_HOST" ]; then
  [ -n "$REPORTS_TO" ] || PEER_FLAGS+=(--reports-to "$TO")
  ssh "${PEER_SSH[@]}" "$SSH_HOST" "d=\"\${PLAYGROUND_DATA_DIR:-\$HOME/.playground}\" && mkdir -p \"\$d/$(dirname "$BRIEF")\" && cat > \"\$d/$BRIEF\"" <"$DATA/$BRIEF" ||
    refuse "it cannot copy the brief to $SSH_HOST over ssh"
  if ! ssh "${PEER_SSH[@]}" "$SSH_HOST" "$PEER_ENV $(printf '%q ' "$MAIN/scripts/spawn.sh" worker "$NAME" "$BRIEF" "${PEER_FLAGS[@]}")" </dev/null; then
    refuse "$SSH_HOST's spawn.sh refused the start, or ssh could not reach it, so nothing runs there and this machine writes no row"
  fi
  [ -z "$CHECK" ] || exit 0
  { mkdir -p "$DATA/peers" && printf '%s %s\n' "$SSH_HOST" "$SSH_KEY" >"$DATA/peers/$NAME"; } ||
    echo "spawn.sh: $NAME runs on $SSH_HOST, but its handle could not be written to $SHOWN/peers/$NAME, so close and read cannot reach it from here" >&2
  said=$(env $UNSET "$BUN" "$ROSTER" set "$NAME" kind=worker status=working "machine=$SSH_HOST" "reportsTo=$TO" "task=$SHOWN/$BRIEF" "title=$TITLE_ARG" 2>&1 >/dev/null) ||
    echo "spawn.sh: $NAME runs on $SSH_HOST, but its roster write failed (${said:-no answer}); record it with $BUN $ROSTER set $NAME machine=$SSH_HOST reportsTo=$TO" >&2
  exit 0
fi
# A resume runs the session the way its start recorded; only a start takes a backend fresh.
PIN_GIVEN=
if [ "$MODE" = resume ]; then
  if [ -e "$PINS/$NAME" ]; then
    [ -z "$BACKEND$HARNESS$LOCAL_PORT" ] || refuse "the pin decides how $NAME runs; --backend, --harness or --server would change it mid-life. Close it and start it again instead."
    pin=$(cat "$PINS/$NAME") || refuse "it cannot read the backend pin for $NAME"
    # Its words, one space apart, as readPin() reads them, so a hand edit's spacing changes nothing.
    read -ra pin_words <<<"$pin" || true
    pin=${pin_words[*]+"${pin_words[*]}"}
    # A pin names its harness, then its backend (HARNESSES in packages/settings/src/harnesses.ts); one written before the harness split names its backend alone.
    case "$pin" in
      glm | "claude-code glm") BACKEND=glm ;;
      "claude-code local") BACKEND=local ;;
      "claude-code local "*)
        [[ ${pin#claude-code local } =~ ^[1-9][0-9]*$ ]] || refuse "the backend pin for $NAME reads $pin, whose port is no number: it cannot know which local model $NAME ran on. Fix or remove $SHOWN/backends/$NAME, then resume."
        BACKEND=local LOCAL_PORT=${pin#claude-code local } ;;
      claude | "claude-code claude") ;;
      "codex openai") HARNESS=codex ;;
      *) refuse "the backend pin for $NAME reads none of claude-code claude, claude-code glm, claude-code local (with or without a port), codex openai, glm or claude: it cannot know how $NAME ran. Fix or remove $SHOWN/backends/$NAME, then resume." ;;
    esac
  elif [ -n "$BACKEND$HARNESS" ]; then
    PIN_GIVEN=1
  else
    if [ "$ROLE" = reviewer ] || [ "$ROLE" = tester ]; then
      refuse "no backend pin for $NAME: it cannot know how $NAME ran. Resume it with --backend claude, which records the pin."
    fi
    refuse "no backend pin for $NAME: it cannot know how $NAME ran. Resume it with --backend glm, --backend local or --backend claude, whichever it ran on, which records the pin."
  fi
fi
# Codex runs the first dispatcher alone, on the one login its CODEX_HOME holds, with the model and effort its own config names.
if [ "$HARNESS" = codex ]; then
  { [ -n "$FIRST" ] && [[ $MODE =~ ^(manager|resume)$ ]]; } || refuse "Codex runs the first dispatcher alone, in a workspace of its own (spawn.sh manager $(dispatcher_of 1) <brief> --harness codex), not $NAME"
  [ -z "$BACKEND$ACCOUNT$CLAUDE_MODEL$EFFORT" ] || refuse "Codex runs on the login and model its CODEX_HOME holds, so it takes no --backend, --account, --model or --effort"
  # A Codex session runs only on a scratch data folder until phase 3 of the harness layer lifts this, once a live probe has passed.
  # The live data folder is the one dataDir() gives with no PLAYGROUND_DATA_DIR set.
  live=$(cd / && env $UNSET -u PLAYGROUND_DATA_DIR "$BUN" --no-env-file -e "import { dataDir } from '$REPO/packages/env/src/data-dir.ts'; console.log(dataDir())") || refuse "bun could not resolve the live data folder"
  [ "$(cd -P "$DATA" 2>/dev/null && pwd -P)" != "$(cd -P "$live" 2>/dev/null && pwd -P)" ] ||
    refuse "Codex starts only on a scratch data folder (PLAYGROUND_DATA_DIR naming one) until phase 3 of the harness layer (the plan-harness-layer doc) lifts that, once a live probe has passed, and $SHOWN is the live one"
fi
# Every start and resume runs in herdr, the one runtime: a resume reads no pin, and the write below rewrites it whatever word it held.
RUNTIMES="$DATA/runtimes"
case "${RUNTIME:=herdr}" in
  herdr) ;;
  *) refuse "--runtime takes herdr, not $RUNTIME" ;;
esac
# the Keychain service each account's long-lived token is kept under: usage.keychainService, else its default when the reader cannot answer
KEYCHAIN=$(setting_text usage.keychainService)
KEYCHAIN=${KEYCHAIN:-playground-claude-oauth}
# Whether --account names the login the launch runs on with no --account, read from its config.
own_login() {
  python3 -I - "$(own_config)" "$ACCOUNT" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as f:
        email = (json.load(f).get("oauthAccount") or {}).get("emailAddress")
except Exception:
    sys.exit(1)
sys.exit(0 if isinstance(email, str) and email.lower() == sys.argv[2].lower() else 1)
PY
}
# Whether the Keychain holds service $1's item for account $2: only that it exists, with no -w, so the token is never read here. Claude Code's sandbox (SANDBOX_RUNTIME=1 in its shell) can close the Keychain, which then reads as no item, so a start from inside it names the check it leaves to the new pane's shell, which runs outside the sandbox and stops on a missing item before claude runs.
keychain_has() {
  security find-generic-password -s "$1" -a "$2" >/dev/null 2>&1 && return
  [ "${SANDBOX_RUNTIME:-}" = 1 ] || return 1
  echo "spawn.sh: the sandbox closes the Keychain to this shell, so the new pane checks the $1 item for $2" >&2
}
# The email goes into the pane's command, so it is a plain local@domain: no quote, space or $.
plain_account() {
  [[ $ACCOUNT =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || refuse "--account takes a plain email, not $ACCOUNT"
}
# An --account, or the login the usage gate picks for a bare spawn, is a second login whose Keychain item exists.
check_account() {
  plain_account
  ! own_login || refuse "--account $ACCOUNT is this machine's own Claude login, whose usage the session would share unchecked: name a second account"
  keychain_has "$KEYCHAIN" "$ACCOUNT" || refuse "the Keychain holds no $KEYCHAIN item for $ACCOUNT"
}
# --account naming this machine's own login starts on it with no token, as a bare start does, its usage judged by that login's reading and the split skipped.
OWN_LOGIN=
# A local session runs on a placeholder token, so no login of either kind reaches it.
[ "$BACKEND" != local ] || [ -z "$ACCOUNT" ] || refuse "a session on a local model takes no --account: it runs on a placeholder token"
if [ -n "$ACCOUNT" ] && [ "$BACKEND" != glm ] && own_login; then
  OWN_LOGIN=$ACCOUNT
  ACCOUNT=
fi
# An account usage.accounts (playground accounts list) no longer lists is one the factory no longer holds, so a session on it fails at sign-in: refused by name while the list holds a Claude row, but this machine's own login, moved to OWN_LOGIN above.
if [ -n "$ACCOUNT" ] && [ "$BACKEND" != glm ]; then
  HELD=$(python3 -I -c 'import json, sys
rows = [r["email"] for r in json.loads(sys.argv[1]) if isinstance(r, dict) and r.get("provider", "claude") == "claude" and isinstance(r.get("email"), str)]
print("" if not rows or sys.argv[2].lower() in (r.lower() for r in rows) else ", ".join(rows))' "${USAGE_ACCOUNTS:-[]}" "$ACCOUNT") || refuse "it cannot read usage.accounts to check that the factory holds --account $ACCOUNT"
  [ -z "$HELD" ] || refuse "--account $ACCOUNT is not an account the factory holds: playground accounts list lists $HELD"
fi
# --account names a GLM row's label on a GLM start, checked in its block below.
[ -z "$ACCOUNT" ] || [ "$BACKEND" = glm ] || check_account
if [ -n "$BACKEND" ]; then
  case "$BACKEND" in
    glm | local | claude) ;;
    *) refuse "--backend takes glm, local or claude, not $BACKEND" ;;
  esac
  # A checker's verdict gates a merge, so it stays on Claude.
  case "$ROLE" in reviewer | tester) [ "$BACKEND" != claude ] && refuse "a $ROLE runs on Claude, so it takes no --backend $BACKEND" ;; esac
fi
# The second dispatcher: a dispatcher's manager start that is not the first, a dispatcher's name with -2, or a roster slot of 2.
SECOND=
if [ "$KIND" = dispatcher ] && { { [ "$MODE" = manager ] && [ -z "$FIRST" ]; } || second_dispatcher "$NAME" || [ "$(roster_field "$NAME" slot)" = 2 ]; }; then SECOND=1; fi
# Claude plans and researches (the glm rule), and spawn.sh holds that by kind: a manager plans and routes, so every manager kind runs on Claude, but the second dispatcher on GLM or the local model (Inbox #i520).
if [[ $BACKEND =~ ^(glm|local)$ ]] && [ -z "$SECOND" ]; then
  kind=$(kind_of "$NAME")
  [[ ! $(role_of_kind "$kind") =~ ^(dispatcher|lead)$ ]] || refuse "$NAME, a manager of the $kind kind, plans and routes on Claude (the glm rule), so it takes no --backend $BACKEND"
fi
if [ "$BACKEND" = local ]; then
  [ "$(kind_of "$NAME")" != researcher ] || refuse "a researcher researches on Claude, so it takes no --backend local"
  [ -z "$SSH_HOST" ] || refuse "the local model listens on this machine's loopback alone, so an --ssh probe takes no --backend local"
fi
[ -z "$LOCAL_PORT" ] || [ "$BACKEND" = local ] || refuse "--server picks a local model, so it takes --backend local"
# Inbox #i520: the second dispatcher never shares the first's login, so it keeps answering when the first runs out.
if [ -n "$SECOND" ] && [[ ! $BACKEND =~ ^(glm|local)$ ]] && [ -z "$ACCOUNT" ]; then
  refuse "$NAME, the second dispatcher, runs on --backend glm, on --backend local, or on Claude with --account <email>, a second account: on this machine's own login it would run out with the first"
fi
case "${EFFORT:-high}" in
  low | medium | high | xhigh | max) ;;
  *) refuse "--effort takes low, medium, high, xhigh or max, not $EFFORT" ;;
esac
# A resume's own record can name a model a settings change has since taken out of models.claude, so the resume drops it here, for every path that replays the record; any other unlisted model is refused.
GONE_MODEL=
[ -z "$CLAUDE_MODEL" ] || case " $CLAUDE_MODELS " in
  *" $CLAUDE_MODEL "*) ;;
  *)
    [ "$MODE" = resume ] && [[ "$(grep '^exec ' "$RESUME_DIR/$NAME.sh" 2>/dev/null) " == *" --model $CLAUDE_MODEL "* ]] || refuse "--model takes $MODELS, not $CLAUDE_MODEL"
    GONE_MODEL=$CLAUDE_MODEL CLAUDE_MODEL=
    ;;
esac
# A checker's verdict gates a merge, so it stays on Opus, as it stays on Claude.
case "$ROLE" in
  reviewer | tester) [ -z "$CLAUDE_MODEL" ] || [ "$CLAUDE_MODEL" = "$CHECKER_MODEL" ] ||
    refuse "a $ROLE runs on $CHECKER_MODEL, since its verdict gates a merge, so it takes no --model $CLAUDE_MODEL" ;;
esac
OFF_CLAUDE=
[ "$BACKEND" = glm ] && OFF_CLAUDE=GLM
[ "$BACKEND" = local ] && OFF_CLAUDE="the local model"
if [ -n "$OFF_CLAUDE" ]; then
  # The GLM and local launches map every model Claude Code asks for to their own, so a Claude model asked for here would never run; a resume reads the backend from its pin first.
  [ "$BACKEND" != glm ] || [ -z "$CLAUDE_MODEL" ] || refuse "a session on GLM takes no --model: GLM maps every model itself"
  [ "$BACKEND" != local ] || [ -z "$AUTOCOMPACT" ] || refuse "a session on a local model takes no --autocompact: it compacts at 120000 tokens, inside its server's window"
  [ "$BACKEND" != local ] || [ -z "$CLAUDE_MODEL" ] || refuse "a session on a local model takes no --model: the launch maps every model to the served name"
  # No guarded org's data reaches GLM or the local model: a session in a folder named for an org ext.links guards, or on a brief naming a word glm-refused-sources lists, runs on Claude.
  # A failed read of the guarded orgs refuses.
  org=$(checkout_org) || refuse "it cannot read the orgs ext.links guards, so it cannot tell a guarded org's checkout${org:+: $org}"
  [ -z "$org" ] || refuse "$NAME runs in a checkout of $org, an org ext.links guards, so it runs on Claude: start it with --backend claude, closing a $BACKEND-pinned session first"
  if [ -n "${BRIEF:-}" ]; then
    words=$(guard_list glm-refused-sources 2>&1) || refuse "$words"
    named=$(python3 -I -c 'import json, sys; text = open(sys.argv[1], encoding="utf-8", errors="replace").read().lower(); print(next((w for w in json.loads(sys.argv[2]) if w and w.lower() in text), ""))' "$DATA/$BRIEF" "$words") || refuse "it cannot read $SHOWN/$BRIEF for glm-refused-sources' words"
    [ -z "$named" ] || refuse "$BRIEF names $named, a source glm-refused-sources keeps off $OFF_CLAUDE, so it runs on Claude: start it with --backend claude, closing a $BACKEND-pinned session first"
  fi
fi
# The local model answers on this machine's model server port, 8000 unless its models/state.json names a server on 8001 alone (local-cap.ts's herePort, which the local block below takes); a start checks it lists the served name, which also tells the model is up. A test holds it to packages/config/src/console.ts's LOCAL_URL.
LOCAL_URL=http://127.0.0.1:8000
# --server names another model the factory reaches on loopback, the peer's through ops-model-tunnel; local-cap.ts takes only the ports it lists, and this machine's own pins as before.
[ "$LOCAL_PORT" = "${LOCAL_URL##*:}" ] && LOCAL_PORT=
# an eval night's exclusive model lease on the peer in the lease table (leases.json) stops the peer's model, so a start or a resume through the tunnel falls back to this machine's own, a resume keeping its pin for after the night in NIGHT_PIN (packages/scripts/src/leases/cli.ts, PG-4095)
NIGHT_PIN=
if [ -n "$LOCAL_PORT" ] && [ -e "$DATA/ops/leases.json" ] && night=$( (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/leases/cli.ts" --file "$DATA/ops/leases.json" holds model) < /dev/null); then
  read -r night_machine night_until night_holder <<< "$night"
  echo "spawn.sh: $night_holder holds $night_machine's model until $night_until, so the tunnel's port $LOCAL_PORT falls back to this machine's own model" >&2
  [ "$MODE" = resume ] && NIGHT_PIN=$LOCAL_PORT
  LOCAL_PORT=
fi
[ -z "$LOCAL_PORT" ] || LOCAL_URL=http://127.0.0.1:$LOCAL_PORT
# The name serve.sh gives every local model (--served-model-name local), so a swap changes no launch. A test holds it to packages/config/src/console.ts's LOCAL_SERVED.
LOCAL_SERVED=local
if [ "$BACKEND" = local ]; then
  LOCAL_CAP=$( (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/spawn/local-cap.ts" "${LOCAL_URL##*:}") 2>&1) || refuse "$LOCAL_CAP"
  # this machine's own server listens on the port its models/state.json names, which local-cap.ts read
  LOCAL_URL=http://127.0.0.1:$(python3 -I -c 'import json, sys; print(json.loads(sys.argv[1])["port"])' "$LOCAL_CAP") || refuse "local-cap.ts named no port ($LOCAL_CAP)"
  # The room kept for the reply, which shares the server's window.
  LOCAL_MARGIN=8192
  listed=$(curl -sS --max-time 5 "$LOCAL_URL/v1/models" 2>&1) || refuse "the local model at $LOCAL_URL did not answer in 5 s ($listed): ask Ops to bring it up, or start it on --backend glm or claude"
  LOCAL_LEN=$(python3 -I -c 'import json, sys
try:
    card = [m for m in json.loads(sys.argv[1]).get("data", []) if m.get("id") == sys.argv[2]]
except (ValueError, AttributeError, TypeError):
    card = []
if not card:
    sys.exit(1)
n = card[0].get("max_model_len")
print(n if type(n) is int and n > 2 * int(sys.argv[3]) else "")' "$listed" "$LOCAL_SERVED" "$LOCAL_MARGIN") ||
    refuse "the local model at $LOCAL_URL serves no model named $LOCAL_SERVED: ask Ops which model is up, or start it on --backend glm or claude"
  # Claude Code assumes 1M for a model name it does not know, so the session declares the server's own window, its card's max_model_len, less 8192 for the reply that shares it; a card without a number above twice that takes 120000, a round default under K's 131072 less 8192, which is 122880.
  LOCAL_CONTEXT=120000
  [ -n "$LOCAL_LEN" ] && LOCAL_CONTEXT=$((LOCAL_LEN - LOCAL_MARGIN))
fi
if [ "$BACKEND" = glm ]; then
  # The GLM key is a usage.accounts row of provider glm: the one --account labels, else the first; ACCOUNT then empties, since it names a Claude login everywhere below.
  GLM_LABELS=$(setting usage.accounts | python3 -I -c 'import json, sys; [print(a["label"]) for a in json.load(sys.stdin) if a.get("provider") == "glm"]' 2>/dev/null) || GLM_LABELS=
  if [ -n "$ACCOUNT" ]; then
    grep -qxF -- "$ACCOUNT" <<<"$GLM_LABELS" || refuse "--account $ACCOUNT labels no GLM row in usage.accounts${GLM_LABELS:+, which lists $(echo $GLM_LABELS)}"
    GLM_ACCOUNT=$ACCOUNT GLM_GIVEN=$ACCOUNT ACCOUNT=
  else
    GLM_ACCOUNT=$(head -n 1 <<<"$GLM_LABELS") GLM_GIVEN=
    [ -n "$GLM_ACCOUNT" ] || refuse "usage.accounts lists no GLM key: add one with playground accounts add --provider glm --label <label>"
  fi
  keychain_has "$GLM_KEYCHAIN" "$GLM_ACCOUNT" || refuse "the Keychain holds no $GLM_KEYCHAIN item for $GLM_ACCOUNT"
fi

holders=$(live_holders "$NAME") || refuse "it cannot read the live sessions in $REGISTRY"
taken=$(tail -n 1 <<<"$holders" | cut -f 1)
# Claude Code gives a session whose name is taken a generated one, while the roster would still point at the old session.
# It exits 3, so restore tells a live session, which it leaves as it is, from a resume that failed.
[ -z "$taken" ] || [ -n "$CHECK" ] ||
  REFUSE_CODE=3 refuse "a live session already holds the name $NAME (pid $taken), so the new one would start under a generated name. A respawned session takes the name only once the old session is gone: close it first (its handoff written, SESSIONS.md End), then run this again."
# restore's resume leaves a down row down, since a close ends the row, or leaves a parked one parked, before its pane closes: it reads the row once the session is gone and again just before the launch, exiting 4 on a down row, which restore prints as skipped, and its roster write keeps ended (write_row) for a close that lands after that.
restoring_row_down() {
  [ "$MODE" = resume ] && [ -n "${SPAWN_RESTORING:-}" ] || return 1
  row_status=$(roster_field "$NAME" status)
  case "$row_status" in done | ended | parked | paused) return 0 ;; esac
  return 1
}
! restoring_row_down || REFUSE_CODE=4 refuse "its roster row reads $row_status"
# Claude Code asks whether you trust a folder before its first session there and waits with No, exit marked; its yes stays in its config as projects[<folder>].hasTrustDialogAccepted, read on the session's folder and each folder above it up to the checkout's root and no further (measured on 2.1.325), so the yes on the checkout's root covers every worktree in it and a yes on a folder above the checkout counts for nothing.
# A Claude session in this checkout starts only once that yes is there, which install.sh records for the checkout it cloned and first run's Trust this folder records otherwise; a folder outside it keeps herdr_answer's answer, and an --ssh probe's claude runs on the other machine, whose own config it reads.
claude_trusts() {
  python3 -I - "$(own_config)" "$1" "$2" <<'PY'
import json, os, sys
try:
    projects = json.load(open(sys.argv[1])).get("projects") or {}
except Exception:
    sys.exit(1)
yes = set()
for path, project in projects.items():
    if isinstance(project, dict) and project.get("hasTrustDialogAccepted") is True:
        yes |= {os.path.abspath(path), os.path.realpath(path)}
for d, top in ((os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3])), (os.path.realpath(sys.argv[2]), os.path.realpath(sys.argv[3]))):
    while True:
        if d in yes:
            sys.exit(0)
        if d == top or os.path.dirname(d) == d:
            break
        d = os.path.dirname(d)
sys.exit(1)
PY
}
if [ "$HARNESS" != codex ] && [ -z "$SSH_HOST" ]; then
  for checkout in "$MAIN" "${PLAYGROUND_REPO:-$MAIN}"; do
    [[ ${DIR:-$REPO}/ == "$checkout"/* ]] || continue
    claude_trusts "${DIR:-$REPO}" "$checkout" ||
      refuse "Claude Code would stop on its folder trust question in ${DIR:-$REPO}, since $(own_config) holds no yes for $checkout: click Trust this folder on Claude Code's card, in the Dashboard's first run or Settings' Harness section, then start it again"
    break
  done
fi
# The item's size and its load units: --size, else small for a checker, a short read run-slot.sh knows no name for, else the roster and plan.json through run-slot.sh's own reader
[ -n "$SIZE" ] || case "$ROLE" in reviewer | tester) SIZE=small ;; esac
case "$SIZE" in
  small) ITEM="small 1" ;; medium) ITEM="medium 2" ;; big) ITEM="big 3" ;;
  *) ITEM=$(bash "$REPO/scripts/ops/run-slot.sh" size "$NAME" 2>/dev/null) || ITEM= ;;
esac
case "$ITEM" in "small 1" | "medium 2" | "big 3") ;; *) ITEM="medium 2" ;; esac
PRIORITY_FILE= FOCUS_HOLDS= CHECKS_FOR=
# A reviewer's or tester's worker, the one a column reports to or a resume's roster row serves, as focus reads it below, whose own window passes the checker's start too, flag or none, but never focus, since a window ranks work and focus clears the machine for one urgent thing (FOCUS_HOLDS)
case "$ROLE" in reviewer | tester) CHECKS_FOR=${TO:-${serves:-}} ;; esac
if [ -n "$PRIORITY" ]; then
  priority_file || if [ -n "$PRIORITY_KEPT" ]; then
    refuse "--priority starts only on a priority file that passes it, and none in $DATA does: $PRIORITY_KEPT; a session's own window passes only its own start and its reviewer's and tester's, and playground priority on $NAME --reason \"<why>\" opens one, on the owner's or the dispatcher's word"
  else
    refuse "--priority starts only while a priority file stands in $DATA (priority.json, priority-start.json or another priority-<name>.json), and none does: playground priority on <session> --reason \"<why>\" opens one, on the owner's or the dispatcher's word"
  fi
# A checker of a worker whose own window stands takes that window with no flag and no window of its own (issue 3417)
elif [ -n "$CHECKS_FOR" ] && [ "$(bash "$REPO/scripts/ops/run-slot.sh" window "$DATA/priority-$CHECKS_FOR.json" 2>/dev/null)" = "$CHECKS_FOR" ]; then
  PRIORITY_FILE="$DATA/priority-$CHECKS_FOR.json" FOCUS_HOLDS=1
# A start in a guarded org's checkout while an org job's window stands (run-slot.sh org-window, which the lanes read too) takes the path a job's own --priority start takes, with no flag: it passes the load and slots gates and marks its row, but never focus (the dispatcher, 27 Nov: firefighting goes first in its hours)
elif org=$(checkout_org) && [ -n "$org" ] && PLAYGROUND_DATA_DIR="$DATA" bash "$REPO/scripts/ops/run-slot.sh" org-window 2>/dev/null; then
  PRIORITY_FILE="$DATA/ops/jobs.json" FOCUS_HOLDS=1
fi
# JUST_CLOSED names a just-closed resume, whose pass playbook's SPAWN.md, Capacity gate, holds: a resume within 15 minutes of spawn.sh closing its row while it read live, as a Claude Code update's close and resume are.
JUST_CLOSED=
if [ "$MODE" = resume ] && [ -f "$DATA/closes/$NAME" ] && read -r closed_at closed_iso closed_was < "$DATA/closes/$NAME"; then
  case "${closed_was:-none}" in
    none | ended | parked | paused | done) ;;
    *) if [[ $closed_at =~ ^[0-9]+$ ]] && age=$(($(date -u +%s) - closed_at)) && [ "$age" -ge 0 ] && [ "$age" -le 900 ]; then JUST_CLOSED="its $closed_was row closed at $closed_iso"; fi ;;
  esac
fi
# While focus stands (playground focus), one session has the Mac, so a start waits for its end, but for that session's own start or resume, its reviewer and tester, and a --priority start on a priority file that passes it (priority_file, below).
if FOCUS=$(python3 -I - "$DATA/focus.json" <<'PY' 2>/dev/null
import datetime, json, sys
try:
    f = json.load(open(sys.argv[1]))
    until = datetime.datetime.fromisoformat(f["until"].replace("Z", "+00:00"))
except Exception:
    sys.exit(1)
if until <= datetime.datetime.now(datetime.timezone.utc):
    sys.exit(1)
why = " ".join(str(f.get("reason") or "").split())
print(f"{f.get('session')} until {f['until']}" + (f', its reason "{why}"' if why else ""))
PY
); then
  # the focused session itself starts, by its whole name, and its own reviewer and tester start, the one a column reports to or a resume's roster row serves, so an urgent fix is still checked, and a --priority start goes on while a priority file passes it, a job's own start file included, since no gate but the machine's own delays a job's ticket start
  { [ -n "$PRIORITY_FILE" ] && [ -z "$FOCUS_HOLDS" ]; } || [ "$NAME" = "${FOCUS%% until *}" ] || case "$ROLE" in reviewer | tester) [ "${TO:-${serves:-}}" = "${FOCUS%% until *}" ] ;; *) false ;; esac ||
    refuse "focus stands for $FOCUS, so no new session starts until it ends but that session itself, its own reviewer and its tester (playground focus off ends it)"
fi
# With no id, the one transcript in the folder's project folder (named from its real path) that names the session gives the id; none or several would leave Claude's resume picker finding nothing or waiting on a choice nobody makes, so both refuse; the check reads every transcript there, so the gate reads first as --check does, logging no start, and the gate proper runs after it.
if [ -n "$NAME_PROJECT" ]; then
  (CHECK=1 && gate_capacity) > /dev/null || exit $?
  named=$(grep -l -m 1 -F -e "\"customTitle\":\"$NAME\"" -e "\"agentName\":\"$NAME\"" "$NAME_PROJECT"/*.jsonl 2> /dev/null) || named=
  [ -n "$named" ] ||
    refuse "no session named $NAME ran in $DIR, so Claude's resume picker would find nothing there: pass its session id, or resume it in the folder it ran in; find its id with grep -l '\"agentName\":\"$NAME\"' $PROJECTS/*/*.jsonl"
  count=$(printf '%s\n' "$named" | wc -l | tr -d ' ')
  if [ "$count" -gt 1 ]; then
    list=
    while IFS= read -r f; do list="$list${list:+, }$(basename "$f" .jsonl) $(date -u -r "$f" +%FT%TZ)"; done <<< "$named"
    refuse "its resume record names no session id, and $count sessions named $NAME ran in $DIR ($list), so Claude's resume picker would wait on a choice nobody makes: pass one, spawn.sh resume $NAME $DIR <session-id>"
  fi
  SESSION=$(basename "$named" .jsonl)
fi
# New build work waits while too many pull requests are open (playbook's SPAWN.md, Capacity gate); it reads before the capacity gate, whose pass logs a start.
if [ "$MODE" = worker ] && [ -z "$READS_ONLY" ] && ! { org=$(checkout_org) && [ -n "$org" ]; }; then
  if [ -n "$PRIORITY_FILE" ]; then
    echo "spawn.sh: $NAME skips the open pull requests cap, as a priority start on ${PRIORITY_FILE##*/}"
  else
    said=$( (cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/spawn/open-prs.ts" "$(roster_field "$NAME" pr)") 2>&1) || refuse "$said"
  fi
fi
gate_capacity
# Codex runs on the login its CODEX_HOME holds, so a Claude login the usage gate picked stays off its launch.
if [ "$HARNESS" = codex ]; then ACCOUNT= PICKED=; fi
if [ "$RUNTIME" = herdr ]; then
  # herdr names an agent by [a-z][a-z0-9_-]{0,31}, so a longer name could never name the session's agent there.
  [ "${#NAME}" -le 32 ] || refuse "herdr names an agent with at most 32 characters, and $NAME has ${#NAME}"
  herdr_ready "${PLAYGROUND_HERDR_SESSION:-${DESK_HERDR_SESSION:-playground}}"
fi
# A probe runs its shell commands in Claude Code's sandbox, which every child process inherits, so a delete a script makes where no guard hook sees it stays inside the write roots; its settings go in a file of their own.
SANDBOX=
[ "$ROLE" = probe ] && SANDBOX=sandbox-
# --sandbox, or a resumed row that records it, takes the closed sandbox in a file of its own: a probe's, with loopback, the Keychain and the data folder's secret files closed too (scripts/README.md, spawn.sh).
CLOSED=
{ [ -n "$SANDBOX_ARG" ] || { [ "$MODE" = resume ] && [ "$(roster_field "$NAME" sandbox)" = on ]; }; } && CLOSED=1 SANDBOX=sandbox-closed-
[ -z "$SANDBOX" ] || sandbox_ready
if [ -n "$CHECK" ]; then
  echo "ok: $NAME can start"
  exit 0
fi
# The auto-memory trial's arm, by role, as ADR 0022 holds; a fresh worker's turn is written once its roster write runs, so a refused start takes no turn.
MEMORY=off
ARM=
if [ -n "$MEMORY_DIR" ]; then
  MEMORY=on
elif [ -z "$MEMORY_OFF" ] && [ -z "$OFF_CLAUDE" ]; then
  case "$ROLE:$KIND" in
    dispatcher:* | lead:builder | lead:ops | lead:planner)
      # a resume keeps a row --memory off left off, as a worker's keeps its arm
      if [ "$MODE" != resume ] || [ "$(roster_field "$NAME" memory)" != off ]; then
        MEMORY=on MEMORY_DIR="$DATA/memory/$KIND"
      fi
      ;;
    worker:*)
      if [ "$MODE" = resume ]; then
        [ "$(roster_field "$NAME" memory)" = on ] && MEMORY=on
      else
        ARM="$DATA/memory/worker-arm"
        [ "$(cat "$ARM" 2>/dev/null)" = off ] && MEMORY=on
      fi
      [ "$MEMORY" = on ] && MEMORY_DIR="$DATA/memory/worker-b"
      ;;
  esac
fi
# A session moved off the Desktop folder keeps its transcript in that folder's project, so it is copied to the new folder's, where --resume looks.
if [ -n "${FROM:-}" ] && [[ $SESSION =~ ^[0-9a-f-]{36}$ ]]; then
  old="$(project_of "$FROM")/$SESSION.jsonl"
  new=$(project_of "$(cd -P "$DIR" && pwd -P)")
  if [ ! -e "$new/$SESSION.jsonl" ] && [ -e "$old" ]; then
    { mkdir -p "$new" && cp -p "$old" "$new/"; } || refuse "it cannot copy $SESSION's transcript into $new"
  fi
fi

# A data folder PLAYGROUND_DATA_DIR named goes into the session's environment, so its hooks read the folder this launch wrote.
CARRY=; [ -n "${PLAYGROUND_DATA_DIR:-}" ] && CARRY="PLAYGROUND_DATA_DIR=$(printf %q "$DATA") "
# A reviewer or tester whose every pull request is on a repo the default gh login owns or github.reviewerRepos lists posts as a github.reviewers login, gh reading its config in the data folder's gh-reviewer; every other start keeps the default login.
if [[ $ROLE =~ ^(reviewer|tester)$ ]]; then
  factory=$(setting_text factory.repo)
  [ -n "$factory" ] || factory=$(git -C "$MAIN" remote get-url origin 2>/dev/null | sed -nE 's#^.*github\.com[:/]([^/]+/[^/]+)/?$#\1#p' | sed 's/\.git$//') || factory=
  reviewers=$(setting github.reviewers) owner=
  case "$reviewers" in *'"'*) owner=$(env -u GH_CONFIG_DIR gh api user --jq .login 2>/dev/null) || owner= ;; esac
  if python3 -I - "$reviewers" "$(setting github.reviewerRepos)" "$factory" "${PR_ARG:-$(roster_field "$NAME" pr)}" "$owner" <<'PY'
import json, re, sys
reviewers, repos = (json.loads(v or "[]") for v in sys.argv[1:3])
pull = r"#?\d+|https://github\.com/([^/]+/[^/]+)/pull/\d+"
named = [m.group(1) or sys.argv[3] for word in sys.argv[4].split(",") if (m := re.fullmatch(pull, word))]
listed = {repo.lower() for repo in repos}
own = sys.argv[5].lower() + "/"
sys.exit(0 if reviewers and named and all(repo.lower().startswith(own) or repo.lower() in listed for repo in named) else 1)
PY
  then
    # on Linux in gh's own file, since a restart locks the login keyring; a Mac's Keychain opens with the sign-in
    plain=; [ "$(uname -s)" = Linux ] && plain=" --insecure-storage"
    [ -f "$DATA/gh-reviewer/hosts.yml" ] || refuse "this $ROLE's repo takes a github.reviewers login, and $DATA/gh-reviewer holds no hosts.yml: sign the reviewer login in there with GH_CONFIG_DIR=$DATA/gh-reviewer gh auth login$plain, or empty github.reviewers"
    CARRY="${CARRY}GH_CONFIG_DIR=$(printf %q "$DATA/gh-reviewer") "
  fi
fi
# Claude Code reads the alias sonnet, a helper's from the factory settings, as its own default, so a Claude start names models.claude's first Sonnet; GLM and the local model map it themselves below.
SONNET=
if [ -z "$OFF_CLAUDE" ] && [ "$HARNESS" != codex ]; then SONNET=$(printf '%s\n' $CLAUDE_MODELS | grep -m1 '^claude-sonnet-' || true); fi
# A message waits until the running command ends, so a dispatcher's foreground command goes on in the background after 15 s; a lead, a worker and a checker keep Claude Code's own limit.
ASIDE=; [ "$ROLE" = dispatcher ] && ASIDE="CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS=15000 "
LAUNCH="env ${UNSET}${CARRY}${ASIDE}PLAYGROUND_ROLE=$ROLE claude"
# Single quotes keep the lookup as text, so the pane's own shell reads the token, never into an argv, this script's output or the roster; the pane stops on an empty one before claude runs.
[ -n "$ACCOUNT" ] && LAUNCH='tk="$(security find-generic-password -s '"$KEYCHAIN"' -a '"$ACCOUNT"' -w)" || exit 1; [ -n "$tk" ] || { echo "The '"$KEYCHAIN"' item for '"$ACCOUNT"' holds an empty token; save it again with security add-generic-password -s '"$KEYCHAIN"' -a '"$ACCOUNT"' -w, then respawn." >&2; exit 1; }; CLAUDE_CODE_OAUTH_TOKEN="$tk" '"$LAUNCH"
# Remote Control forms no link for a start on a token (CLAUDE_CODE_OAUTH_TOKEN, measured), so SendMessage never reaches it: --remote-control warns on an --account start, and on an --ssh one whose machine holds no claude.ai sign-in.
if [ -n "$REMOTE_CONTROL" ] && { [ -n "$ACCOUNT" ] || [ -n "$TOKEN_ONLY" ]; }; then
  [ -n "$ACCOUNT" ] && on="--account $ACCOUNT starts it on a token" || on="$SSH_HOST holds no claude.ai sign-in (~/.claude/.credentials.json), so it runs on a token"
  echo "spawn.sh: --remote-control $REMOTE_CONTROL forms no Remote Control link, since $on; for a link, start it on a claude.ai sign-in: no --account, on a machine signed in to claude.ai" >&2
fi
MODEL=${CLAUDE_MODEL:-$DEFAULT_MODEL}
case "$ROLE" in reviewer | tester) MODEL=$CHECKER_MODEL ;; esac
GLM_MODEL="'$GLM_ID[1m]'"
if [ "$BACKEND" = glm ]; then
  # Every model Claude Code asks for (a subagent's, the small fast one) goes to GLM, so nothing falls back to a Claude login. Flash carries 3x the plan's quota of glm-5.3 (Z.ai), and the Max plan's 28k credits per 5h burned to empty in one morning on glm-5.3 (16 Oct), so flash it is. The [1m] suffix gives Claude Code GLM's 1M window: without it Claude Code takes an unknown model's small default, and a session that loads the factory's rules compacts over and over (16 Oct). It compacts by default in the factory's one window, as a Claude session does (below). Claude Code turns tool search off for a base URL that is not Anthropic's, so every MCP tool's schema would load at start, 230k on this machine (measured, 16 Oct); ENABLE_TOOL_SEARCH=true defers them again, to 58k at start, and GLM loads and calls a deferred tool (measured). The quotes keep zsh from reading the brackets as a glob.
  LAUNCH='tk="$(security find-generic-password -s '"$GLM_KEYCHAIN"' -a '"$GLM_ACCOUNT"' -w)" || exit 1; [ -n "$tk" ] || { echo "The '"$GLM_KEYCHAIN"' item for '"$GLM_ACCOUNT"' holds an empty token; save it again with playground accounts add --provider glm --label '"$GLM_ACCOUNT"', then respawn." >&2; exit 1; }; ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic ANTHROPIC_AUTH_TOKEN="$tk" ANTHROPIC_DEFAULT_OPUS_MODEL='"$GLM_MODEL"' ANTHROPIC_DEFAULT_SONNET_MODEL='"$GLM_MODEL"' ANTHROPIC_DEFAULT_HAIKU_MODEL='"$GLM_ID"' ENABLE_TOOL_SEARCH=true '"$LAUNCH"
  MODEL=$GLM_MODEL
fi
# The local model maps every model Claude Code asks for to the served name, on its loopback port and a placeholder token, the tool search deferred as on GLM.
# One Read returns at most 8000 tokens unless it sets allow_large, 25,000 by default, since a few whole large files filled a local session's 120k window in 25 minutes and its compaction never ended; a longer file reads by range.
# Its chat template reads no effort, so each effort sets Claude Code's thinking instead (measured on M, 17 Nov: vLLM ends thinking at the cap; off answered 10-30x sooner, and was wrong where uncapped thinking was right): low turns it off by sending thinking disabled in the request body, since Claude Code sends no thinking field at MAX_THINKING_TOKENS=0 off Anthropic's API and the server thinks without one (local-thinking-check.ts), medium caps it at 8192 tokens with adaptive thinking off, since adaptive thinking ignores MAX_THINKING_TOKENS, and high and above leave it uncapped.
if [ "$BACKEND" = local ]; then
  case "${EFFORT:-high}" in
    low) THINKING="thinking off; CLAUDE_CODE_EXTRA_BODY='{\"thinking\":{\"type\":\"disabled\"}}' " ;;
    medium) THINKING="thinking capped at 8192 tokens; CLAUDE_CODE_MODEL_CAPABILITIES=$LOCAL_SERVED=-adaptive_thinking MAX_THINKING_TOKENS=8192 " ;;
    *) THINKING="thinking uncapped; " ;;
  esac
  LAUNCH=": effort ${EFFORT:-high}, ${THINKING}ANTHROPIC_BASE_URL=$LOCAL_URL ANTHROPIC_AUTH_TOKEN=local ANTHROPIC_DEFAULT_OPUS_MODEL=$LOCAL_SERVED ANTHROPIC_DEFAULT_SONNET_MODEL=$LOCAL_SERVED ANTHROPIC_DEFAULT_HAIKU_MODEL=$LOCAL_SERVED CLAUDE_CODE_MAX_CONTEXT_TOKENS=$LOCAL_CONTEXT CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS=8000 ENABLE_TOOL_SEARCH=true $LAUNCH"
  MODEL=$LOCAL_SERVED
  # The compact window, capped at the declared one above, so a session on a smaller server compacts at its window instead.
  WINDOW=120000
fi
[ -z "$GONE_MODEL" ] || echo "spawn.sh: $NAME resumes on $MODEL, since models.claude no longer lists $GONE_MODEL, the model its resume record names" >&2
# Every kind compacts by default in one window, context.window (400k unless set), GLM's included (a local session's is 120k, set above), the window the factory's settings give a session spawn.sh did not start; it was read with the model settings above.
# The window reaches the session through its one settings file, built here from the factory's on every launch so the two never drift, one file per backend. On GLM: the user settings may turn on telemetry to an org's usage collector, which counts Claude usage alone, so a GLM session exports none. Claude Code keeps only the last --settings, and the user settings' env beats a variable on the launch line (both measured by a reviewer, 16 Oct), so the session's one settings file also turns the telemetry off (measured from a folder outside any checkout, 16 Oct: a SessionStart hook ran, no-env-dump refused printenv, and no metric left).
TAG=
[ -n "$OFF_CLAUDE" ] && TAG=$BACKEND-
# A manager hands every build, read or research to a worker session (playbook's **workers**), so its file of its own denies the Agent and Workflow tools, which a bare deny takes out of its tools; every other session keeps both, a reviewer's code-review sub-agents among them.
MANAGER=
case "$ROLE" in dispatcher | lead) MANAGER=manager- ;; esac
BUILT="$DATA/factory-settings-$TAG$MANAGER$SANDBOX$((WINDOW / 1000))k.json"
# The closed sandbox's file holds the session's own worktree, so each session builds its own, and a later start never rewrites the file a live one runs on.
[ -n "$CLOSED" ] && BUILT="$DATA/factory-settings-$TAG$SANDBOX$((WINDOW / 1000))k-$NAME.json"
# A --memory launch builds a file of its own, so the shared one every other session reads keeps the factory's memory off.
[ -n "$MEMORY_DIR" ] && BUILT="$DATA/factory-settings-$TAG$SANDBOX$((WINDOW / 1000))k-memory-$NAME.json"
# A fresh --sandbox worker or reviewer with no --in starts in a worktree of its own, made here outside the sandbox, since Claude Code's sandbox keeps the repository's .git/worktrees read-only but for the folder a session starts in (SPAWN.md, --sandbox).
# A reviewer of this checkout's own PR takes code-review-loop's review-<n> clone, which nightly-clean removes once the PR closes; any other session a folder by its own name.
TREE=
if [ -n "$SANDBOX_ARG" ] && [ -z "$IN_DIR" ] && [[ $ROLE =~ ^(worker|reviewer)$ ]]; then
  leaf=$NAME first=${PR_ARG%%,*}
  # origin as configured, which names the PR's repository even where an insteadOf points its fetches elsewhere
  origin=$(git -C "$MAIN" config --get remote.origin.url 2>/dev/null) || origin=
  [[ $origin =~ github\.com[:/]([^/]+/[^/]+)$ ]] && origin=${BASH_REMATCH[1]%.git} || origin=
  ref=refs/heads/canary
  if [[ $first =~ ^#?([1-9][0-9]*)$ ]] || { [ -n "$origin" ] && [[ $first =~ ^https://github\.com/$origin/pull/([1-9][0-9]*)$ ]]; }; then leaf=review-${BASH_REMATCH[1]} ref=refs/pull/${BASH_REMATCH[1]}/head; fi
  TREE="$MAIN/.claude/worktrees/$leaf"
  if [ ! -e "$TREE" ]; then
    # The worktree starts at the commit the session works from, its PR's head for a reviewer of this checkout's PR and origin's canary for any other, fetched here, so its first checkout changes no file: the sandbox shuts .claude/ and skills/zerostarter/, which .claude/skills links to, so a checkout that changes either fails inside it (SPAWN.md, --sandbox).
    at=$(git -C "$MAIN" ls-remote origin "$ref" 2>/dev/null) && at=${at%%[[:space:]]*} || at=
    # GitHub makes a PR's pull ref a little after the PR opens, so while it has none the PR's branch stands in, taken only at the head GitHub names for the PR, as pr:merge's fetchHead does
    if [ -z "$at" ] && [[ $ref == refs/pull/* ]] && [ -n "$origin" ]; then
      pull_n=${ref#refs/pull/}
      head_of=$(gh pr view "${pull_n%/head}" -R "$origin" --json headRefName,headRefOid --jq '.headRefName + " " + .headRefOid' 2>/dev/null) || head_of=
      if [ -n "$head_of" ]; then
        head_branch=${head_of% *} head_oid=${head_of##* }
        head_tip=$(git -C "$MAIN" ls-remote origin "refs/heads/$head_branch" 2>/dev/null) && head_tip=${head_tip%%[[:space:]]*} || head_tip=
        head_seen=${head_tip:0:7}
        [ "$head_tip" = "$head_oid" ] || refuse "$ref is missing, and its branch $head_branch is at ${head_seen:-nothing}, not the head ${head_oid:0:7}, so $NAME has no commit to start its worktree at"
        ref=refs/heads/$head_branch at=$head_tip
      fi
    fi
    [ -n "$at" ] || refuse "git ls-remote origin $ref read no commit, so $NAME has no commit to start its worktree at"
    git -C "$MAIN" cat-file -e "$at^{commit}" 2>/dev/null || git -C "$MAIN" fetch -q --no-write-fetch-head origin "$ref" 2>/dev/null
    git -C "$MAIN" cat-file -e "$at^{commit}" 2>/dev/null || refuse "git fetch origin $ref did not bring $at, so $NAME has no commit to start its worktree at"
    made=$(git -C "$MAIN" worktree add -q --detach "$TREE" "$at" 2>&1) || refuse "git worktree add $TREE failed, so $NAME has no worktree to start in: ${made%%$'\n'*}"
  fi
  # A worker's worktree takes its .env by the dev skill's Start, since pre-commit's env-keys step refuses a commit in a checkout with none; firstEnv leaves an .env already there alone, and the paths reach bun as arguments.
  if [ "$ROLE" = worker ]; then
    "$BUN" --no-env-file -e 'require(process.argv[1]).firstEnv(process.argv[2])' "$TREE/api/hono/src/lib/dev/first-env.ts" "$TREE" >/dev/null 2>&1 || true
    [ -e "$TREE/.env" ] || refuse "$TREE has no .env, and firstEnv could not start one from its .env.example, so $NAME's first commit would be refused: start one by the dev skill's Start, then start it again"
  fi
  DIR=$(cd -P "$TREE" && pwd -P)
fi
# The live dashboard's branch, live.branch, which a closed session's refs stay shut to beside canary and main; its default when the setting reads empty, so the deny never drops.
LIVE=
[ -n "$CLOSED" ] && { LIVE=$(setting_text live.branch); LIVE=${LIVE:-live/dashboard}; }
# The folder the session runs in, as the launch below moves to it.
OWN=${DIR:-$REPO}
[ "$MODE" = column ] && [ -z "$TREE" ] && OWN=$REPO
# The session's temp folder, which its sandbox may write: macOS's per-user one, else on Linux, whose getconf has no such name and whose /tmp every user and session shares, a folder of the session's own that mktemp makes under /tmp at each launch, mode 700, which the launch sets as TMPDIR; a sandboxed start there builds a file of its own, since the folder is the session's.
TEMP=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || TEMP=
LINUX_TEMP=
if [ -z "$TEMP" ]; then
  LINUX_TEMP=$(mktemp -d "/tmp/playground-$NAME.XXXXXX") || refuse "mktemp -d under /tmp failed, so $NAME has no temp folder of its own"
  TEMP=$LINUX_TEMP
  [ -n "$SANDBOX" ] && [ "$BUILT" = "$DATA/factory-settings-$TAG$MANAGER$SANDBOX$((WINDOW / 1000))k.json" ] && BUILT="$DATA/factory-settings-$TAG$MANAGER$SANDBOX$((WINDOW / 1000))k-$NAME.json"
fi
# An --ssh probe's temp folder on the other machine, which its settings, skills and brief are copied into: this one's own name on Linux, else a new name under /tmp.
REMOTE=
[ -z "$SSH_HOST" ] || REMOTE=${LINUX_TEMP:-$(mktemp -u "/tmp/playground-$NAME.XXXXXX")}
# Its sandbox writes that folder, the TMPDIR it runs with there, in a settings file of its own, since the shared one holds this machine's temp folder.
if [ -n "$REMOTE" ] && [ "$REMOTE" != "$TEMP" ]; then
  TEMP=$REMOTE
  [[ $BUILT == *-"$NAME".json ]] || BUILT="${BUILT%.json}-$NAME.json"
fi
python3 -I - "$SETTINGS" "$BUILT" "$WINDOW" "$BACKEND" "$SANDBOX" "$DATA" "$HERDR_DIR" "$MAIN" "$TEMP" "$OWN" "$MEMORY_DIR" "$MANAGER" "$CLOSED" "$LIVE" <<'PY' || refuse "it cannot build $BUILT from $SETTINGS"
import json, os, sys
src, dst, window, backend, sandbox, data, herdr, main, temp, own, memory, manager, closed, live = sys.argv[1:15]
settings = json.load(open(src))
settings["autoCompactWindow"] = int(window)
if manager:
    permissions = settings.get("permissions", {})
    settings["permissions"] = {**permissions, "deny": sorted({*permissions.get("deny", []), "Agent", "Workflow"})}
# The home skill set link-skills.sh turns on at user scope stays off here, since the session loads its own set (below) and two plugins that ship one name refuse it at call time.
settings["enabledPlugins"] = {**settings.get("enabledPlugins", {}), "ws-home@ws": False}
# The Vercel plugin's MCP tools do not fit the local model's window once a session loads one tool through ToolSearch.
if backend == "local":
    settings["enabledPlugins"]["vercel@claude-plugins-official"] = False
if backend in ("glm", "local"):
    settings["env"] = {**settings.get("env", {}), "CLAUDE_CODE_ENABLE_TELEMETRY": "0", "OTEL_METRICS_EXPORTER": "none"}
if sandbox:
    # The sandbox lets a session write its own folder, the main checkout or a worktree in it; a deny wins over that, so every entry of the main checkout is denied, .git and every other worktree included, but the path down to a worktree the session runs in.
    own = os.path.realpath(own)
    git = os.path.join(main, ".git")
    # The closed sandbox lets a session fetch, commit and push in the worktree it runs in: that worktree and its .git/worktrees entry, and what git writes in the common dir.
    work = set()
    if closed:
        work = {os.path.join(git, entry) for entry in ("FETCH_HEAD", "logs", "objects", "refs")}
        link = os.path.join(own, ".git")
        if os.path.isfile(link):
            entry = os.path.realpath(os.path.join(own, open(link).read().split("gitdir:", 1)[-1].strip()))
            if entry.startswith(os.path.join(git, "worktrees") + os.sep):
                work |= {own, entry}
    kept = work | {own}
    def denied(folder):
        paths = [os.path.join(folder, entry) for entry in sorted(os.listdir(folder))]
        return [d for p in paths if p not in kept for d in (denied(p) if any(k.startswith(p + os.sep) for k in kept) else [p])]
    # The extensions root, the data folder's extensions folder, which every guard reads its lists from, is denied too, so a sandboxed session writes the rest of the data folder alone.
    deny = denied(main) + [os.path.join(data, "extensions")]
    # The branches the main checkout, the merge flow and the live dashboard follow stay shut inside the refs and logs a closed session writes, and so does packed-refs, which git makes only when it packs.
    if closed:
        shut = [os.path.join(git, *parts, branch) for parts in (("refs", "heads"), ("logs", "refs", "heads")) for branch in ("canary", "main", live)] + [os.path.join(git, "packed-refs")]
        deny += [path for path in shut if path not in deny]
    home = os.path.expanduser("~")
    settings["sandbox"] = {
        # Bypass mode would run the unsandboxed retry with no prompt, and a sandbox that cannot start would run every command unsandboxed.
        "allowUnsandboxedCommands": False,
        "enabled": True,
        # gh, a Go CLI, verifies TLS through trustd, which the sandbox closes without this.
        "enableWeakerNetworkIsolation": True,
        # Docker cannot run in the sandbox, and a wildcard in an exclusion spans arguments, so only the read-only listing leaves it when typed; a script's own docker stays inside, its socket closed.
        "excludedCommands": ["docker ps", "docker ps *"],
        "failIfUnavailable": True,
        "filesystem": {
            "allowWrite": sorted({data, os.path.join(home, ".agent-browser"), os.path.join(home, ".bun", "install", "cache"), os.path.join(home, ".cache", "turbo"), os.path.join(home, ".portless")} | ({temp.rstrip("/")} if temp else set()) | work),
            "denyWrite": deny,
        },
        "network": {"allowLocalBinding": True, "allowUnixSockets": sorted({herdr, os.path.join(home, ".agent-browser")})},
    }
    if closed:
        # Claude Code's sandbox opens loopback whole or not at all (allowLocalBinding gives every localhost port), and portless's proxy serves the live API's name on the same port as every other stack's, so loopback closes whole; a strict list keeps outbound hosts to the ones a worker's loop reads, since bypass mode lets any other pass. The Keychain's login items are files the client reads itself, so a read deny on its folder refuses them; on Linux Claude Code's login file and the secret store's folder stand in for them.
        secrets = [os.path.join(data, name) for name in ("dumps", "remote-key.json", "secrets", "whatsapp")]
        settings["sandbox"]["filesystem"]["denyRead"] = sorted([os.path.join(home, ".claude", ".credentials.json"), os.path.join(home, "Library", "Keychains")] + secrets)
        settings["sandbox"]["filesystem"]["denyWrite"] = deny + secrets
        settings["sandbox"]["network"] = {
            "allowedDomains": ["api.github.com", "github.com", "registry.npmjs.org"],
            "allowUnixSockets": settings["sandbox"]["network"]["allowUnixSockets"],
            "strictAllowlist": True,
        }
        # gpg writes its home folder to sign, which stays shut since gpg-agent runs the programs its config there names outside the sandbox, so a closed session's commits go unsigned; pr:merge's squash is GitHub's own commit.
        settings["env"] = {**settings.get("env", {}), "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "commit.gpgsign", "GIT_CONFIG_VALUE_0": "false"}
if memory:
    settings["autoMemoryEnabled"] = True
    settings["autoMemoryDirectory"] = memory
tmp = f"{dst}.{os.getpid()}.tmp"
with open(tmp, "w") as f:
    json.dump(settings, f, indent=2)
os.replace(tmp, dst)
PY
SETTINGS=$BUILT
SETTINGS_AT=$SETTINGS
[ -z "$REMOTE" ] || SETTINGS_AT="$REMOTE/$(basename "$SETTINGS")"
# The factory's sessions run in bypass mode, passed here so it never rests on the machine's own settings: a session in another mode holds every cross-session message for approval.
FLAGS="--model $MODEL --effort ${EFFORT:-high} --settings $SETTINGS_AT --dangerously-skip-permissions"
# The flag wins over the settings file's autoCompactWindow, as Claude Code's docs say (model-config, Set the auto-compact window).
[ -z "$AUTOCOMPACT" ] || FLAGS+=" --autocompact $AUTOCOMPACT"
[ -z "$REMOTE_CONTROL" ] || FLAGS+=" --remote-control $REMOTE_CONTROL"
# The skills: one merged plugin per session, from the login's scope, its repo's org, core, then each always org's new names, less each skill whose SKILL.md its checkout's .claude/skills already holds byte for byte, loaded in place by --plugin-dir, from the data folder this launch reads (under inscope ~/.claude's, not the workspace's); the resolver writes it fresh on every spawn, so a skill `playground ext add` puts in an extension reaches the next session with no install. A column runs in this checkout.
SKILLS_REPO=$OWN
PLUGIN=$(PLAYGROUND_DATA_DIR="$DATA" "$BUN" --no-env-file "$REPO/packages/scripts/src/playground/orgs.ts" resolve --repo "$SKILLS_REPO") && [ -d "$PLUGIN" ] || refuse "playground orgs resolve gave no skill plugin for $SKILLS_REPO"
PLUGIN_AT=$PLUGIN
[ -z "$REMOTE" ] || PLUGIN_AT="$REMOTE/$(basename "$PLUGIN")"
FLAGS+=" --plugin-dir $(printf %q "$PLUGIN_AT")"
# An --ssh probe reads its brief from the copy in its remote folder, since this machine's data folder is not there.
BRIEF_AT=$SHOWN/$BRIEF
[ -z "$REMOTE" ] || BRIEF_AT="$REMOTE/$(basename "$BRIEF")"
READ="Load the playbook skill first. Your brief is in $BRIEF_AT: read it in full and follow it."
# Two GLM workers searched ToolSearch for Read, Bash and Skill, found none since it lists only deferred tools, and stopped as if they had none.
[ -n "$OFF_CLAUDE" ] && READ="$READ Skill, Read, Bash, Edit and Write are already loaded; ToolSearch lists only deferred tools."
# A herdr start names its session id up front, so its resume record can resume exactly that session.
SID=${SESSION:-}
if [ "$RUNTIME" = herdr ] && [ "$MODE" != resume ]; then
  SID=$(uuidgen | tr 'A-F' 'a-f') || refuse "it cannot make a session id (uuidgen)"
fi
FRESH=
if [ "$MODE" = resume ]; then
  COMMAND="$LAUNCH --resume $SESSION -n $NAME $FLAGS"
  PROMPT=
  # A herdr session that never took a message has no transcript, so --resume finds no conversation, while --session-id refuses an id that has one (both measured on claude in herdr): it starts afresh under its own id and name, with the prompt its start recorded.
  # A Codex thread that never wrote its rollout has nothing to resume either, so it starts afresh the same way, under the thread its new beat names.
  saved=$(find "$PROJECTS" -mindepth 2 -maxdepth 2 -name "$SESSION.jsonl" -print -quit 2>/dev/null) || saved=
  if [ "$HARNESS" = codex ]; then saved=$(find "$DATA/codex/sessions" -name "rollout-*-$SESSION.jsonl" -print -quit 2>/dev/null) || saved=; fi
  if [ "$RUNTIME" = herdr ] && [[ $SESSION =~ ^[0-9a-f-]{36}$ ]] && [ -z "$saved" ]; then
    FRESH=1
    COMMAND="$LAUNCH --session-id $SESSION -n $NAME $FLAGS"
    PROMPT=$(cat "$RESUME_DIR/$NAME.prompt" 2>/dev/null) || PROMPT=
    # The prompt goes into the launch inside double quotes, so a quote, $, backquote or backslash would end or run them.
    if [[ $PROMPT == *[\"\$\`\\]* || $PROMPT == *$'\n'* ]]; then
      echo "spawn.sh: $NAME starts afresh without its prompt, since its recorded prompt holds a quote, \$, backquote or backslash" >&2
      PROMPT=
    fi
  else
    # Whom it reports to, by scripts/README.md's order, so the re-sends reach the right session; a value that is not a session name would break the launch's quotes.
    if [[ $ROLE =~ ^(reviewer|tester)$ ]]; then
      UP=$(roster_field "$NAME" worker)
    else
      UP=$(roster_field "$NAME" reportsTo)
      word "$UP" || UP=$(roster_field "$NAME" lead)
    fi
    word "$UP" || UP=$(sed -n 's/.*; you report to \([A-Za-z0-9-]*\)\..*/\1/p' "$RESUME_DIR/$NAME.prompt" 2>/dev/null | head -1) || UP=
    # A session idle at the restart takes no turn, so it would never act on after-resume's context.
    PROMPT="You are $NAME, resumed after a restart${UP:+; you report to $UP}. Act on the after-resume instruction in your context first, then carry on."
  fi
  [ -z "$BRIEF" ] || PROMPT="You are $NAME, resumed. $READ"
  [ -z "$PROMPT" ] || COMMAND="$COMMAND \"$PROMPT\""
else
  BINDS=
  [ "$ROLE" = worker ] && [ -z "$OFF_CLAUDE" ] && [ -z "$READS_ONLY" ] && [ -f "$DATA/brief-rush.md" ] && BINDS=" $SHOWN/brief-rush.md binds you too, on this Claude lane."
  WHO="a $ROLE in the Playground factory; you report to $TO"
  REPORT=" Report to $TO with SendMessage (to: $TO)."
  # SendMessage reaches no session on another machine, so a start over --ssh, or one a peer's spawn.sh asked for, reports through the outbox, which ops-peer-relay copies across, and waits on its own queue for the answers.
  [ -z "$SSH_HOST${PLAYGROUND_FROM_PEER:-}" ] || REPORT=" Report to $TO with: playground send $TO <your text>, since SendMessage does not reach $TO from this machine, and keep playground alerts-wait $NAME running as a background task, started again after each line it prints, for the answers."
  if [ "$ROLE" = dispatcher ]; then
    WHO="the Playground factory's dispatcher; $TO briefs you with a handoff"
    [ -z "$FIRST" ] || WHO="the Playground factory's dispatcher; you work with the owner, who talks to you here and in the Dashboard's chat"
    REPORT=
  fi
  PROMPT="You are $NAME, $WHO. $READ$BINDS$REPORT"
  COMMAND="$LAUNCH --session-id $SID -n $NAME $FLAGS \"$PROMPT\""
fi
# Codex's launch: its CODEX_HOME's files are written fresh each launch, and its hooks always run trusted, since a hook with no recorded trust is silently dropped (measured); the session id comes from the SessionStart beat its hook writes, read after the pane runs.
BEAT=
if [ "$HARNESS" = codex ]; then
  CODEX=$(command -v codex) || refuse "codex is not on PATH, so $NAME cannot start in Codex"
  CODEX_HOME="$DATA/codex"
  BEAT="$DATA/launch/$NAME.beat"
  mkdir -p "$CODEX_HOME/app-server-daemon" || refuse "it cannot prepare $CODEX_HOME"
  # The factory's guards as Codex loads them (packages/scripts/src/codex-hooks.ts), with the beat added below.
  GUARDS=$(cd / && env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/codex-hooks.ts" "$REPO/scripts/factory-settings.json") || refuse "it cannot render $CODEX_HOME's hooks.json from the factory's settings"
  python3 -I - "$CODEX_HOME" "$(cd -P "$OWN" && pwd -P)" "$GUARDS" <<'PY' || refuse "it cannot write $CODEX_HOME's config.toml and hooks.json"
import json, os, sys
home, folder, guards = sys.argv[1:4]
def write(name, text):
    tmp = os.path.join(home, f"{name}.{os.getpid()}.tmp")
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, os.path.join(home, name))
# The login stays in CODEX_HOME's auth.json, no update check or self-update runs mid-session, and the session's folder is trusted, so no prompt waits on the owner.
write("config.toml", f'cli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\n\n[projects.{json.dumps(folder)}]\ntrust_level = "trusted"\n')
write(os.path.join("app-server-daemon", "settings.json"), json.dumps({"autoUpdateEnabled": False}) + "\n")
# The beat lands whole: written beside its path, then moved onto it, so the wait never reads half of it. A Codex start stops when PowerShell is installed, so the beat names a pwsh or powershell on PATH, or at /usr/local/bin/pwsh, where Codex also looks (shell_detect.rs, codex-cli 0.167.1), in place of the thread.
beat = {"hooks": [{"command": 'f="$SPAWN_CODEX_BEAT"; p=$(command -v pwsh || command -v powershell || { [ -x /usr/local/bin/pwsh ] && echo /usr/local/bin/pwsh; }); if [ -n "$p" ]; then printf \'{"powershell":"%s"}\\n\' "$p" > "$f.tmp"; else cat > "$f.tmp"; fi && mv "$f.tmp" "$f"', "timeout": 10, "type": "command"}], "matcher": ""}
hooks = json.loads(guards)
hooks.setdefault("SessionStart", []).append(beat)
write("hooks.json", json.dumps({"hooks": hooks}, indent=2) + "\n")
PY
  LAUNCH="env ${UNSET}${CARRY}PLAYGROUND_ROLE=$ROLE CODEX_HOME=$(printf %q "$CODEX_HOME") SPAWN_CODEX_BEAT=$(printf %q "$BEAT") $(printf %q "$CODEX")"
  if [ "$MODE" = resume ] && [ -z "$FRESH" ]; then
    COMMAND="$LAUNCH resume --dangerously-bypass-hook-trust $SESSION"
  else
    COMMAND="$LAUNCH --dangerously-bypass-hook-trust"
  fi
  [ -z "$PROMPT" ] || COMMAND="$COMMAND \"$PROMPT\""
fi
# The pane's shell runs this text, so the whole launch goes in a subshell: a failed Keychain read's exit ends only that, the message stays on the pane, and tk dies with it.
COMMAND="($COMMAND)"
# An --ssh probe's pane copies the settings file, the skill plugin and the brief into its new remote folder, which mkdir refuses to reuse, then runs the launch there under ssh -tt, whose hangup ends the remote claude when spawn.sh close closes the pane; the other machine's shell reads the command, an --account token's lookup included, as this pane's would, with its own $HOME/.bun/bin put on PATH there, since ssh's command PATH is the system's alone.
if [ -n "$SSH_HOST" ]; then
  SSH_OPTS="-i $(printf %q "$SSH_KEY") -o IdentitiesOnly=yes -o BatchMode=yes"
  COPY="tar -cf - -C $(printf %q "$(dirname "$SETTINGS")") $(printf %q "$(basename "$SETTINGS")") -C $(printf %q "$(dirname "$PLUGIN")") $(printf %q "$(basename "$PLUGIN")") -C $(printf %q "$(dirname "$DATA/$BRIEF")") $(printf %q "$(basename "$BRIEF")")"
  ON_REMOTE="cd $(printf %q "$OWN") && export TMPDIR=$(printf %q "$REMOTE") PLAYGROUND_REPO=$(printf %q "$MAIN") ${SONNET:+ANTHROPIC_DEFAULT_SONNET_MODEL=$SONNET }PATH=\"\$HOME/.bun/bin:\$PATH\" && $COMMAND"
  COMMAND="$COPY | ssh $SSH_OPTS $SSH_HOST 'mkdir -m 700 $REMOTE && tar -xf - -C $REMOTE' || exit 1"$'\n'"exec ssh $SSH_OPTS -tt $SSH_HOST $(printf %q "$ON_REMOTE")"
fi

# Claude Code's PR footer polls gh auth token in every session, and on a Linux machine with no desktop each poll meets a locked login keyring, whose daemon keeps the file handles of each failed prompt until gh hangs. The key is read from Claude Code's own config alone, never a settings file, so a start here writes it there once, in one atomic move, since running sessions share the file; an --ssh start's claude reads the other machine's.
if [ "$(uname -s)" = Linux ] && [ -z "$SSH_HOST" ] && [ "$HARNESS" != codex ]; then
  python3 -I - "$(own_config)" <<'PY' || echo "spawn.sh: it could not turn off Claude Code's PR footer in $(own_config), so $NAME's footer polls gh auth token" >&2
import json, os, sys
path = os.path.realpath(sys.argv[1])
if not os.path.exists(path):
    sys.exit(0)
with open(path) as f:
    config = json.load(f)
if config.get("prStatusFooterEnabled") is not False:
    config["prStatusFooterEnabled"] = False
    part = f"{path}.{os.getpid()}.tmp"
    with os.fdopen(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, os.stat(path).st_mode & 0o777), "w") as f:
        json.dump(config, f, indent=2)
    os.replace(part, path)
PY
fi

# macOS types at most MAX_CANON 1024 bytes into a pane, and a GLM worker's launch line crosses it (1,025 bytes, measured), so the tail never arrives and the pane waits at >. The same text runs from a file instead: the typed line names the file alone, and the file, read by the pane's own shell, holds the Keychain lookup, never a token. Its first line removes the file, so no past launch outlives its pane to be rerun past this script's refusals.
LAUNCH_DIR="$DATA/launch"
mkdir -p "$LAUNCH_DIR" && chmod 700 "$LAUNCH_DIR" || refuse "it cannot prepare $LAUNCH_DIR"
LAUNCH_FILE="$LAUNCH_DIR/$NAME.sh"
# A session writes its notes and logs to its own scratchpad from its first step, so the folder is there, owner-only, before the pane opens.
SCRATCHPAD="$DATA/scratchpad/$NAME"
mkdir -p "$SCRATCHPAD" && chmod 700 "$SCRATCHPAD" || refuse "it cannot prepare $SCRATCHPAD"
[ -z "$BEAT" ] || rm -f -- "$BEAT"
# The factory's hooks read PLAYGROUND_REPO before the session's own folder, so the launch file's second line exports this script's main checkout: a session in a worktree, or outside any Playground checkout, runs the main checkout's guards.
HEAD_LINES=
if [ "$RUNTIME" = herdr ]; then
  CWD=${DIR:-}
  [ "$MODE" = column ] && [ -z "$TREE" ] && CWD=$REPO
  mkdir -p "$RESUME_DIR" && chmod 700 "$RESUME_DIR" || refuse "it cannot prepare $RESUME_DIR"
  # A pane herdr restored keeps the folder it had, so the launch moves to the session's own; a resume stamps each run in <name>.ran, so you can see when a restore ran it.
  HEAD_LINES="cd $(printf %q "$CWD") || exit 1"$'\n'
  # A herdr server hands its panes the shell basics alone, so the launch gives the session its temp folder (TEMP, above): on macOS its per-user one, keeping one already set; on Linux the session's own, always, since an inherited TMPDIR there (an rc file's /tmp) would widen the sandbox's and no-raw-spawn's temp folder to what every session shares.
  if [ -n "$LINUX_TEMP" ]; then
    HEAD_LINES+="export TMPDIR=$(printf %q "$LINUX_TEMP")"$'\n'
  else
    HEAD_LINES+='export TMPDIR="${TMPDIR:-$(getconf DARWIN_USER_TEMP_DIR)}"'$'\n'
  fi
  [ "$MODE" = resume ] && HEAD_LINES+="date -u +%FT%TZ >> $(printf %q "$RESUME_DIR/$NAME.ran")"$'\n'
fi
[ -z "$SONNET" ] || HEAD_LINES+="export ANTHROPIC_DEFAULT_SONNET_MODEL=$SONNET"$'\n'
(umask 077 && printf 'rm -f -- "$0"\n%sexport PLAYGROUND_SKILLS=%q\nexport PLAYGROUND_REPO=%q\n%s' "$HEAD_LINES" "$PLUGIN_AT/skills" "$MAIN" "$COMMAND" > "$LAUNCH_FILE" && chmod 700 "$LAUNCH_FILE") ||
  refuse "it cannot write $LAUNCH_FILE"

# Claude's folder trust and MCP picker approve a folder in the owner's name, so spawn.sh answers them only under the two roots the owner trusts (#i502, #i503); anywhere else the prompt stays for the owner.
# herdr matches one screen row at a time, and a narrow column wraps each row, so the trust and ready patterns are each a part short enough for a narrow row to keep.
TRUST_RE='Yes, I trust'
# The pickers' own titles (Claude Code 2.1.319), since a REPL's status line can name an MCP server too: one server's, then several servers', which leads with their count.
MCP_RE='New MCP server found in this project|[0-9]+ new MCP servers found'
# Claude Code's mode mark leads its status line and survives the cut: 27 columns read "⏵⏵ bypass permissions" and 12 read "⏵⏵" (measured, 24 Oct).
READY_RE='⏵⏵'
# The servers an MCP picker's screen shows, one a line: the one server's name from its title, or each `[✔] <name>` row under several servers' title.
mcp_names() {
  hr pane read "$PANE" --source recent-unwrapped --lines 80 | python3 -I -c '
import re, sys
rows = sys.stdin.read().splitlines()
titles = [i for i, r in enumerate(rows) if re.search(r"New MCP server found in this project|[0-9]+ new MCP servers found", r)]
if not titles:
    sys.exit(1)
one = re.search(r"New MCP server found in this project: (.+?)\s*$", rows[titles[-1]])
if one:
    print(one.group(1))
    sys.exit(0)
for r in rows[titles[-1] + 1:]:
    row = re.search(r"\[[^\]]?\]\s*(\S.*?)\s*$", r)
    if row:
        print(row.group(1))
'
}
# The row a prompt's pointer marks, the last row that leads with ❯, after the last row $1 matches when given one.
focused_row() {
  hr pane read "$PANE" --source recent-unwrapped --lines 80 | python3 -I -c '
import re, sys
rows = sys.stdin.read().splitlines()
if sys.argv[1]:
    titles = [i for i, r in enumerate(rows) if re.search(sys.argv[1], r)]
    rows = rows[titles[-1] + 1:] if titles else []
focused = [r for r in rows if r.lstrip().startswith("❯")]
print(focused[-1].lstrip()[1:].strip() if focused else "")
' "${1:-}"
}
# The trust prompt's first warning that is the owner's to weigh, printed, else nothing: each one Claude Code 2.1.353 gives of a command the folder's config runs, and any this list does not know, so a new version's wording never gets a yes.
# The ones passed run nothing, but for the servers of .mcp.json files, passed when ~/.mcp.json alone defines them. A narrow pane wraps a warning, so the rows are read as one line.
trust_warns() {
  local servers=
  mcp_factory_only 0 </dev/null >/dev/null && servers="|Sessions started here launch, without asking, "
  hr pane read "$PANE" --source recent-unwrapped --lines 80 | python3 -I -c '
import re, sys
opens = r"This folder |Sessions started here |Couldn.t check "
passed = r"This folder (changes where automatic memory is written|adds .* to the workspace|pre-approves |is part of the repository at )|Sessions started here can read, edit, and execute files" + sys.argv[1]
for warning in re.findall(rf"(?:{opens}).*?(?={opens}|❯|No, exit|Yes, I trust|$)", " ".join(sys.stdin.read().split())):
    if not re.match(passed, warning):
        print(warning.strip())
        break' "$servers"
}
# Why the picker is the owner's, printed, unless the names on stdin are $1 servers, each one of the factory's own MCP file, ~/.mcp.json, the only servers spawn.sh enables in the owner's name.
# Claude Code merges the .mcp.json of $CWD and of each folder above it but /, the nearest taking a name over, so another on that walk that defines a server leaves the picker to the owner; a plugin's server reads "<name> (from plugin <plugin>)", which no key matches.
mcp_factory_only() {
  python3 -I -c '
import json, os, sys
def stop(why):
    print(why)
    sys.exit(1)
factory = os.path.realpath(sys.argv[1])
try:
    servers = set(json.load(open(factory))["mcpServers"])
except Exception:
    stop(f"has no server list it can read in {sys.argv[1]}")
d = os.path.realpath(sys.argv[3])
while d != os.path.dirname(d):
    f = os.path.join(d, ".mcp.json")
    if os.path.lexists(f) and os.path.realpath(f) != factory:
        try:
            other = json.load(open(f)).get("mcpServers") or {}
        except Exception:
            other = None
        if other != {}:
            stop(f"also reads {f}")
    d = os.path.dirname(d)
names = set(sys.stdin.read().splitlines()) - {""}
if len(names) != int(sys.argv[2]) or not names <= servers:
    stop(f"lists a server from outside {sys.argv[1]}")' "$HOME/.mcp.json" "$1" "$CWD"
}
# The screens come in order (trust, then the MCP picker, then the REPL), so each wait looks only for what can still come and a screen already answered never matches twice. One key a request, since herdr drops part of several keys sent together.
herdr_answer() {
  local want="$TRUST_RE|$MCP_RE|$READY_RE" line k n names why target focused
  while :; do
    line=$(hr pane wait-output "$PANE" --regex "$want" --source visible --timeout 120000 |
      python3 -I -c 'import json, sys; print(json.load(sys.stdin)["result"]["matched_line"])' 2>/dev/null) ||
      { echo "spawn.sh: $NAME showed no REPL within 2 minutes; read it with herdr pane read $PANE" >&2; return 1; }
    if grep -q "$READY_RE" <<<"$line"; then
      return 0
    elif [[ $want == "$TRUST_RE|"* ]] && grep -q "$TRUST_RE" <<<"$line"; then
      trusted_root "$CWD" ||
        { echo "spawn.sh: $NAME waits at Claude's folder trust prompt for $CWD, outside $(code_root) and each org's folder, so it is the owner's to answer" >&2; return 1; }
      # Claude Code drops keys in a prompt's first 250 ms and marks "No, exit" at the start, so it waits first, sends a dropped down once more, and sends Enter only to the yes.
      sleep 0.5
      why=$(trust_warns) || return 1
      [ -z "$why" ] ||
        { echo "spawn.sh: $NAME waits at Claude's folder trust prompt for $CWD, which warns \"$why\", so it is the owner's to answer" >&2; return 1; }
      for k in 1 2; do
        hr pane send-keys "$PANE" down >/dev/null || return 1
        sleep 0.5
        focused=$(focused_row)
        [[ $focused == *"No, exit"* ]] || break
      done
      [[ $focused == *"$TRUST_RE"* ]] ||
        { echo "spawn.sh: $NAME waits at Claude's folder trust prompt for $CWD with \"${focused:-no row}\" marked where \"$TRUST_RE\" was wanted; close it and start it again" >&2; return 1; }
      hr pane send-keys "$PANE" enter >/dev/null || return 1
      want="$MCP_RE|$READY_RE"
    elif [[ $want != "$READY_RE" ]] && grep -qE "$MCP_RE" <<<"$line"; then
      trusted_root "$CWD" ||
        { echo "spawn.sh: $NAME waits at Claude's MCP server picker for $CWD, outside $(code_root) and each org's folder, so it is the owner's to answer" >&2; return 1; }
      # Esc on either picker writes its servers to disabledMcpjsonServers, so the answer enables them, and only the factory's own: Claude Code drops keys in a picker's first 250 ms, so it waits first.
      sleep 0.5
      n=1
      [[ $line =~ ([0-9]+)\ new\ MCP\ servers ]] && n=${BASH_REMATCH[1]}
      names=$(mcp_names)
      # Several servers show five rows at a time, scrolled with the focus, so each move down reads the rows it brings in; a picker left before "Enable selected" writes nothing.
      for ((k = 1; k < n; k++)); do
        hr pane send-keys "$PANE" down >/dev/null || return 1
        sleep 0.2
        names+=$'\n'$(mcp_names)
      done
      why=$(mcp_factory_only "$n" <<<"$names") ||
        { echo "spawn.sh: $NAME waits at Claude's MCP server picker for $CWD, which $why, so it is the owner's to answer" >&2; return 1; }
      # Then "Enable selected", one row below the last server with all selected at the start, or one server's "Use this MCP server", two rows above the focused "Continue without".
      # herdr can drop a key, and Enter on "Use this and all future MCP servers" would trust every later .mcp.json of the folder unseen, so Enter goes only to the row the pointer marks as the one wanted.
      if [ "$n" -gt 1 ]; then
        hr pane send-keys "$PANE" down >/dev/null || return 1
        target="Enable selected"
      else
        hr pane send-keys "$PANE" up >/dev/null && hr pane send-keys "$PANE" up >/dev/null || return 1
        target="Use this MCP server"
      fi
      sleep 0.2
      focused=$(focused_row "$MCP_RE")
      [ "$focused" = "$target" ] ||
        { echo "spawn.sh: $NAME waits at Claude's MCP server picker for $CWD with \"${focused:-no row}\" marked where \"$target\" was wanted, so it is the owner's to answer" >&2; return 1; }
      hr pane send-keys "$PANE" enter >/dev/null || return 1
      want=$READY_RE
    else
      return 0
    fi
  done
}

# The roster row: a checker's is written before its pane opens, since no-outside-pr-code reads the PR it names at the session's first tool call, and every other row once its session has started.
write_row() {
  set -- set "$NAME" "kind=$KIND"
  # A resume, or a start that reuses an ended name, runs the session again, so a row close or auto-end ended, one marked done, or one parked while its start waited, reads starting once more (roster.ts drops a parked row's hold as it leaves parked); a live row keeps its status, and so does restore's resume, whose row a close can end mid-launch.
  [[ $(roster_field "$NAME" status) =~ ^(done|ended|parked)$ ]] && [ -z "${SPAWN_RESTORING:-}" ] && set -- "$@" "status=starting"
  # A checker's --pr replaces an ended or done row's prs, the PRs it last served, and its pr, which auto-end's merge check and the checker's write mode read, with the first pull request named; on any other row, a parked one included, or none, it joins prs, as assign does, and gives a row with no pr the first pull request named.
  if [ -n "$PR_ARG" ]; then
    first_pull=
    IFS=, read -ra prs_named <<<"$PR_ARG"
    for one in "${prs_named[@]}"; do
      if [[ $one =~ ^(#?[1-9][0-9]*|https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*)$ ]]; then
        first_pull=$one
        break
      fi
    done
    if [[ $(roster_field "$NAME" status) =~ ^(done|ended)$ ]]; then
      set -- "$@" "prs=$PR_ARG" "pr=$first_pull"
    else
      set -- "$@" "prs+=$PR_ARG"
      [ -n "$(roster_field "$NAME" pr)" ] || set -- "$@" "pr=$first_pull"
    fi
  fi
  # A second dispatcher started under an <id>-dispatcher name records its slot, which roster.ts who dispatcher 2 reads; a dispatcher's name with -2 holds slot 2 by its name.
  [ "$MODE" = manager ] && [ "$KIND" = dispatcher ] && [ -z "$FIRST" ] && ! second_dispatcher "$NAME" && set -- "$@" "slot=2"
  if [ "$MODE" = column ]; then
    [[ $ROLE =~ ^(reviewer|tester)$ ]] && { [ "$(kind_of_name "$TO")" = worker ] || [ "$(roster_kind "$TO")" = worker ]; } && set -- "$@" "worker=$TO"
  else
    # A worker or runner records whom it reports to, --reports-to's session or its lead's seat, which the Dashboard's tree and every escalation read; a resume keeps the row's.
    [[ $MODE =~ ^(worker|runner)$ ]] && set -- "$@" "reportsTo=$TO"
    # A session in a workspace of its own clears the roster surface a column's anchor left; its pane's label carries its name.
    set -- "$@" "surface="
  fi
  # set keeps an entry's work for a respawned session, and creates a new one.
  roster() { said=$(env $UNSET "$BUN" "$ROSTER" "$@" 2>&1 >/dev/null); }
  # An entry with no title shows its first ask as its sidebar row, so a new probe takes a words-only default, a new runner its name, and a respawned one keeps the title its entry already holds, a resumed <id>-probe setting none since only a start sets TO; a worker's or checker's title is TITLE_ARG, above.
  TITLE=
  if [ "$ROLE" = probe ]; then
    [[ $NAME == probe-* ]] && TITLE="Probe: ${NAME#probe-}" || [ -z "${TO:-}" ] || TITLE="Probe of $TO"
  elif [ "$ROLE" = runner ]; then
    TITLE=$NAME
  fi
  # The dashboard drops an entry with no task, so a new one takes its brief's path in the data folder, as the first prompt names it, since a session rereads its task from the main checkout (issue 3083), else its role and name; a respawned one keeps its own.
  if [ -n "$BRIEF" ]; then TASK="$SHOWN/$BRIEF"; else TASK="$ROLE $NAME"; fi
  held=$(python3 -I - "$NAME" "$ROSTER_JSON" <<'PY'
import json, sys
name, path = sys.argv[1], sys.argv[2]
filled = lambda entry, key: isinstance(entry.get(key), str) and entry[key] != ""
try:
    entry = next((a for a in json.load(open(path)).get("agents", []) if isinstance(a, dict) and a.get("name") == name), None)
    if not isinstance(entry, dict):
        print("00")
    else:
        print(("1" if entry.get("pr") or filled(entry, "title") else "0") + ("1" if entry.get("pr") or filled(entry, "task") else "0"))
except (OSError, ValueError):
    print("00")
PY
  ) || held=00
  [ -z "$TITLE" ] || [ "${held:0:1}" = 1 ] || set -- "$@" "title=$TITLE"
  [ -z "$TITLE_ARG" ] || set -- "$@" "title=$TITLE_ARG"
  [ "${held:1:1}" = 1 ] || set -- "$@" "task=$TASK"
  set -- "$@" "memory=$MEMORY"
  # A start without the flag clears a row's sandbox=on, so a later resume or restore keeps the settings this start took.
  if [ -n "$CLOSED" ]; then
    set -- "$@" sandbox=on
  elif [ "$MODE" != resume ] && [ "$(roster_field "$NAME" sandbox)" = on ]; then
    set -- "$@" sandbox=
  fi
  # A --priority start on a priority file that passes it marks its row, which the sessions gate leaves out of the count, and a start without it clears the mark, as for sandbox=on.
  if [ -n "$PRIORITY_FILE" ]; then
    set -- "$@" priority=1
  elif [ "$MODE" != resume ] && [ "$(roster_field "$NAME" priority)" = 1 ]; then
    set -- "$@" priority=
  fi
  [ -z "${ARM:-}" ] || { mkdir -p "$DATA/memory" && printf '%s\n' "$MEMORY" > "$ARM"; } || echo "spawn.sh: $NAME $WHEN, but the memory trial's turn could not be written to $ARM" >&2
  said=
  if ! roster "$@"; then
    [ -n "$said" ] && echo "roster.ts says: $said" >&2
    # A checker's row is written before its pane opens, so a failed write refuses the start, its launch file removed as every later refusal removes it, since a row naming no PR would hold the checker in read mode.
    [ -z "$ROW_FIRST" ] || { rm -f -- "$LAUNCH_FILE"; refuse "its roster write failed before its pane opened, so its row may name no PR; record it with $BUN $ROSTER $*, then start it again"; }
    echo "spawn.sh: $NAME $WHEN, but its roster write failed; record it with $BUN $ROSTER $*" >&2
  fi
}
ROW_FIRST=
[[ $ROLE =~ ^(reviewer|tester)$ ]] && ROW_FIRST=1
[ -z "$ROW_FIRST" ] || WHEN="is starting" write_row

if [ "$RUNTIME" = herdr ]; then
  # A restarted server brings each pane back as a shell under its label, so a resume reopens the session in the pane that held it, while it holds no agent; the live-name check above has already refused a live session.
  placed=
  if [ "$MODE" = resume ]; then
    # A list herdr will not give leaves placed empty, so the session opens in a workspace of its own rather than ending the script under set -e.
    placed=$(hr pane list 2>/dev/null | python3 -I -c 'import json, sys
try:
    for pane in json.load(sys.stdin)["result"]["panes"]:
        if pane.get("label") == sys.argv[1] and pane.get("agent_status", "unknown") == "unknown" and "agent" not in pane:
            print(pane["pane_id"], pane["workspace_id"])
            break
except (ValueError, KeyError, TypeError):
    pass' "$NAME" || true)
  fi
  out=reused
  # herdr says why it refused on stderr, kept apart from the JSON it answers with, so a refusal names herdr's own words.
  said_file="$LAUNCH_DIR/$NAME.herdr"
  if ! { : > "$said_file"; } 2>/dev/null; then
    rm -f -- "$LAUNCH_FILE"
    refuse "it cannot write $said_file, so nothing was started and no pin was written"
  fi
  if [ -z "$placed" ]; then
    if [ "$MODE" = column ]; then
      out=$(hr pane split "$SURFACE" --direction right --cwd "$REPO" --no-focus 2>>"$said_file" || true)
    else
      out=$(hr workspace create --cwd "$DIR" --label "$NAME" --no-focus 2>>"$said_file" || true)
    fi
    placed=$(python3 -I -c 'import json, sys
try:
    r = json.load(sys.stdin)["result"]
    pane = r.get("root_pane") or r.get("pane")
    print(pane["pane_id"], pane["workspace_id"])
except (ValueError, KeyError, TypeError):
    pass' <<<"$out" || true)
  fi
  PANE=${placed% *} ws=${placed#* }
  if restoring_row_down; then
    rm -f -- "$LAUNCH_FILE" "$said_file"
    [ -z "$placed" ] || [ "$out" = reused ] || hr pane close "$PANE" >/dev/null 2>&1 || true
    REFUSE_CODE=4 refuse "its roster row reads $row_status"
  fi
  # herdr clears an agent's name after every turn (measured), while a pane's label stays and comes back after a restart, so the label carries the name.
  if [ -z "$placed" ] || ! hr pane rename "$PANE" "$NAME" >/dev/null 2>>"$said_file" || ! hr pane run "$PANE" "exec bash '$LAUNCH_FILE'" >/dev/null 2>>"$said_file"; then
    herdr_said=$(tr -s '\n' ' ' 2>/dev/null <"$said_file" || true)
    herdr_said=${herdr_said% }
    rm -f -- "$LAUNCH_FILE" "$said_file"
    [ -z "$placed" ] || [ "$out" = reused ] || hr pane close "$PANE" >/dev/null 2>&1 || true
    # A placed or reused pane's answer is JSON or `reused`, never why, so with herdr silent it names the pane herdr would not use.
    [ -z "$placed" ] || out="herdr would not label pane $PANE or run the launch in it"
    refuse "herdr opened no session for $NAME (${herdr_said:-${out:-no answer from herdr}}), so nothing was started and no pin was written"
  fi
  rm -f -- "$said_file"
  echo "herdr pane $PANE workspace $ws"
  # Codex fails closed: the beat its SessionStart hook writes proves its hooks loaded, and names its thread, so a session with none is stopped within 60 seconds of its start.
  if [ "$HARNESS" = codex ]; then
    for ((tick = 0; tick < 120; tick++)); do
      [ -s "$BEAT" ] && break
      sleep 0.5
    done
    # the beat names the thread, or the PowerShell the start stops on
    SID=$(python3 -I -c 'import json, sys; b = json.load(open(sys.argv[1])); print("powershell " + b["powershell"] if "powershell" in b else b["session_id"])' "$BEAT" 2>/dev/null) || SID=
    rm -f -- "$BEAT"
    if ! [[ $SID =~ ^[0-9a-f-]{36}$ ]]; then
      rm -f -- "$LAUNCH_FILE"
      why="Codex's SessionStart hook wrote no beat within 60 seconds, so its guards may not have loaded"
      [[ $SID != "powershell "* ]] || why="a Codex start stops when PowerShell is installed, and ${SID#powershell } is"
      hr pane close "$PANE" >/dev/null 2>&1 ||
        refuse "$why, and herdr would not close $NAME's pane $PANE, so the session may still run: close that pane yourself"
      # A resume's pin and record stand from its last start, so a later resume tries again.
      left="no pin, record or roster row was written"
      [ "$MODE" != resume ] || left="no new pin, record or roster row was written, so its earlier pin and resume record stand"
      refuse "$why: $NAME's pane $PANE is closed, and $left"
    fi
    # The thread takes the session's name through the app-server's thread/name/set, so Codex's own lists and resume by name find it.
    python3 -I - "$CODEX" "$CODEX_HOME" "$SID" "$NAME" <<'PY' || echo "spawn.sh: $NAME started in Codex, but its thread $SID kept no name" >&2
import json, os, signal, subprocess, sys
codex, home, thread, name = sys.argv[1:5]
server = subprocess.Popen([codex, "app-server"], env={**os.environ, "CODEX_HOME": home}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
# An app-server that answers nothing in 20 seconds is ended with the naming, so none outlives the start.
def give_up(*_):
    server.kill()
    sys.exit(1)
signal.signal(signal.SIGALRM, give_up)
signal.alarm(20)
def call(id, method, params):
    server.stdin.write(json.dumps({"id": id, "method": method, "params": params}, separators=(",", ":"), sort_keys=True) + "\n")
    server.stdin.flush()
    for line in server.stdout:
        answer = json.loads(line)
        if answer.get("id") == id:
            return "error" not in answer
    return False
named = call(1, "initialize", {"clientInfo": {"name": "spawn.sh", "version": "1"}})
server.stdin.write(json.dumps({"method": "initialized"}) + "\n")
named = named and call(2, "thread/name/set", {"name": name, "threadId": thread})
server.stdin.close()
server.wait()
sys.exit(0 if named else 1)
PY
  fi
  # The session's resume record, which spawn.sh restore reads after a server's restart, written once herdr runs the session. It is the one resume that brings it back, with the --account its start was given, the model it started with and an effort other than high (a local session's none), and never a token.
  record="exec $(printf %q "$MAIN/scripts/spawn.sh") resume $(printf '%q ' "$NAME" "$CWD" "$SID")"
  # A login the usage gate picked stays off the exec line, so a restore picks afresh, and on the account line, which ops-unstick and no-headless-login read.
  [ -n "$ACCOUNT" ] && [ -z "$PICKED" ] && record+="--account $ACCOUNT "
  [ -n "$GLM_GIVEN" ] && record+="--account $GLM_GIVEN "
  [ -n "$OWN_LOGIN" ] && record+="--account $OWN_LOGIN "
  [ -n "$CLAUDE_MODEL" ] && record+="--model $CLAUDE_MODEL "
  # a local session comes back at high effort, whatever it started at
  [ -n "$EFFORT" ] && [ "$EFFORT" != high ] && [ "$BACKEND" != local ] && record+="--effort $EFFORT "
  # A probe's own flags ride its record, so restore leaves it down and a resume refuses it rather than bringing it back on this machine.
  [ -n "$REMOTE_CONTROL" ] && record+="--remote-control $REMOTE_CONTROL "
  [ -n "$SSH_HOST" ] && record+="--ssh $SSH_HOST --key $(printf %q "$SSH_KEY") "
  # A checker's start and resume each name its PRs, so its record names them too and resumes as written.
  [[ $ROLE =~ ^(reviewer|tester)$ ]] && [ -n "$PR_ARG" ] && record+="--pr $(printf %q "$PR_ARG") "
  account_line=
  [ -n "$ACCOUNT" ] && account_line="# account: $ACCOUNT"$'\n'
  (umask 077 && printf '#!/bin/bash\n# spawn.sh writes this at every herdr start and resume; spawn.sh restore reads its exec line and the server it ran on.\n# server: %s\n%s%s\n' "$HERDR_SESSION_NAME" "$account_line" "${record% }" > "$RESUME_DIR/$NAME.sh" && chmod 700 "$RESUME_DIR/$NAME.sh") ||
    echo "spawn.sh: $NAME started, but its resume record write failed, so spawn.sh restore cannot bring it back" >&2
  # A start's prompt, which a resume sends again when the session never took it (no transcript yet); it names the brief's file, never its text.
  [ "$MODE" = resume ] || (umask 077 && printf '%s\n' "$PROMPT" > "$RESUME_DIR/$NAME.prompt") ||
    echo "spawn.sh: $NAME started, but its prompt record write failed, so a restore before its first turn starts it without its brief" >&2
  [ "$HARNESS" = codex ] || herdr_answer || true
fi

# The pin lands only once herdr has the session; a healed resume records the backend it was given.
if [ "$MODE" != resume ] || [ -n "$PIN_GIVEN" ]; then
  pin="claude-code ${BACKEND:-claude}${LOCAL_PORT:+ $LOCAL_PORT}${NIGHT_PIN:+ $NIGHT_PIN}"
  [ "$HARNESS" = codex ] && pin="codex openai"
  if ! { mkdir -p "$PINS" && printf '%s\n' "$pin" > "$PINS/$NAME"; }; then
    echo "spawn.sh: $NAME started, but its backend pin write failed; its next resume refuses until the pin reads $pin" >&2
  fi
fi
# a session through the tunnel holds a shared model lease on the peer's server while it lives, which an eval night's exclusive one refuses; spawn.sh close gives it back, and an unreturned one expires (PG-4095)
if [ -n "$LOCAL_PORT" ] && [ "$BACKEND" = local ]; then
  env $UNSET "$BUN" --no-env-file "$REPO/packages/scripts/src/leases/cli.ts" --file "$DATA/ops/leases.json" take model --tunnel "$LOCAL_PORT" --shared --for 12h --holder "$NAME" --reason "a local session through the tunnel" < /dev/null > /dev/null 2>&1 || :
fi
# every local-backend start, one line each in the data folder's ops/local-starts.jsonl, so the night's demand for local workers can be measured (PG-3921)
if [ "$BACKEND" = local ] && [ "$MODE" != resume ]; then
  { mkdir -p "$DATA/ops" && printf '{"at":"%s","name":"%s","port":%s}\n' "$(date -u +%FT%TZ)" "$NAME" "${LOCAL_URL##*:}" >> "$DATA/ops/local-starts.jsonl"; } ||
    echo "spawn.sh: $NAME started, but its line in $SHOWN/ops/local-starts.jsonl was not written" >&2
fi
if ! { mkdir -p "$RUNTIMES" && printf '%s\n' "$RUNTIME" > "$RUNTIMES/$NAME"; }; then
  echo "spawn.sh: $NAME started, but its runtime pin write failed; its next resume opens in herdr all the same" >&2
fi

[ -n "$ROW_FIRST" ] || WHEN=started write_row
