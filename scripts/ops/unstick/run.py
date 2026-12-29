#!/usr/bin/env python3
"""ops-unstick: no factory session sits blocked unseen .

Every CYCLE seconds it reads the screen of every live Claude Code session herdr runs (`herdr pane list`, then
`herdr pane read --source visible` per pane), and matches the blocking states: the
usage-limit dialog, a permission prompt, a picker (AskUserQuestion, plan approval), the folder-trust and MCP-server dialogs, and
"Please run /login". A compacting pane is not one of these: its "esc to interrupt" footer makes blocked() return at once, so compaction is read separately (compaction()). The usage-limit dialog alone is answered, with Escape, and only while the usage file of the account the session's
resume record names, else the machine's own login, says it has room (and was written in the last 15 minutes: room());
it checks 5s later that the dialog cleared and no limit line before its reset
still shows. Nothing else is ever answered (no permission prompt is cancelled; the managers handle
it"): a limit dialog with no room sends a probe's block to its spawner alone (limit_targets), since the capped account's own line names every session on it to the builder and ops (capped_alert), and every other
block goes to the session's manager (alert_to), each through the outbox at first sight and every 10 minutes while it waits, naming the session, the dialog and how long it has waited, unless the session's own session-state hook
recorded it as stuck or failed (hook_owned), since that hook has told the manager already and ops-session-resume escalates it. During an account move (move.json in its state folder names the
dispatcher running it and an `until`), the per-session limit alerts wait and that dispatcher gets one summary line every 10 minutes.
A compacting pane is alerted to its manager when it has held the "Compacting conversation…"
screen past 10 minutes, or at first sight when the stop already sits above the line (a ⎿ notice line reading "Prompt is too long" or an invalid_request API error), naming the session and how long it has compacted; only then is it listed in state.json as a block. For a session the local model does not serve the 10-minute line is wall-clock; a healthy local compaction can run past it (48m on 2026-11-19), so for the local model the 10-minute line reads the spinner's ↓ count unchanged for those 10 minutes, and a count that moves raises nothing. Each re-alerts every REALERT; nothing is pressed in the pane.
A stall alarm tells the builder (it was dispatcher) when the
merge queue holds open PRs that are neither drafts nor held (by this machine's held-prs.json alone) and no session has taken a turn in 10 minutes. state.json in its state folder (ops/unstick) lists what is blocked now. No model call; one instance (flock).
`--once` runs one pass in the foreground and prints it.
"""
import calendar, datetime, fcntl, glob, json, os, re, shutil, subprocess, sys, time

# Code beside beat.py and notify.sh in the repo's scripts/ops; LW, OPS and HERE are in the data folder, $PLAYGROUND_DATA_DIR, else ~/.playground.
CODE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LW = (os.path.abspath(os.environ.get("PLAYGROUND_DATA_DIR") or os.path.expanduser("~/.playground")) if os.path.isabs(os.environ.get("PLAYGROUND_DATA_DIR") or "/") else sys.exit(f"PLAYGROUND_DATA_DIR is relative ({os.environ['PLAYGROUND_DATA_DIR']}), so each process would read it from its own folder: set it to an absolute path"))
OPS = os.path.join(LW, "ops")
HERE = os.path.join(OPS, "unstick")
# read budget (dispatcher, 13 Oct, after the terminal app reached 155% CPU with ~50 sessions): a pass every 120s (planner), under the Dashboard's 3-minute
# freshness for state.json, reading only the screens of sessions whose transcript has been quiet over QUIET_READ; one still writing is at work
CYCLE = 120
QUIET_READ = 60
REALERT = 600
LIMIT_SUMMARY = 3600  # a limit block's alert goes once, then one summary an hour while any holds
LIMIT_KINDS = ("usage-limit", "usage-limit-stuck")  # a session at its usage limit, or one still showing it past its reset
STALL = 600
STARTED = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
ONCE = "--once" in sys.argv
sys.path.insert(0, CODE)
from beat import beat, checkout, gh_down, setting  # noqa: E402

CHECKOUT = checkout()

# Matched against the bottom of the screen only, where a dialog or prompt sits; a transcript line quoting one scrolls above it.
BOTTOM = 30
KINDS = [
    ("usage-limit", re.compile(r"hit your [\w -]*limit|What do you want to do\?", re.I)),
    ("login", re.compile(r"Please run /login|Invalid API key|OAuth token (has )?expired", re.I)),
    ("permission", re.compile(r"Do you want to (proceed|make this edit|create|allow|run|fetch|use|overwrite)", re.I)),
    ("trust", re.compile(r"Is this a project you created or one you trust|trust this folder", re.I)),
    ("mcp", re.compile(r"new MCP servers? found|MCP servers? found in", re.I)),
    ("picker", re.compile(r"Enter to select|Would you like to proceed\?|↑/↓ to navigate|Esc to cancel · Tab", re.I)),
]
# a compaction that hangs is not one of the KINDS above (blocked() bails on its "esc to interrupt" footer), so it is matched below on the compaction spinner line, the lowest such line taken. A "Prompt is too long" or invalid_request stop above the line is a hang (the hung one on 2026-11-19 ran shorter than a healthy one, so time alone cannot tell them apart); STOP takes it only as the ⎿ notice line a turn ends on, as the limit line is, so a line quoting the words is none. TOKEN_RE is the spinner's ↓ N, frozen when a compaction stalls.
COMPACT = re.compile(r"^\s*.\s*Compacting conversation…\s*\(\s*\d")
STOP = re.compile(r"^\s*⎿\s+(?:Prompt is too long|API Error: 4\d\d\b.*invalid_request)", re.I)
TOKEN_RE = re.compile(r"↓\s*([0-9]+(?:\.[0-9]+)?[kmb]?)", re.I)
# The limit dialog proper (a menu under its question), as against the one-line notice a turn prints when it stops on the limit.
# A factory session by its name: an old name's prefix (worker-greed), or an <id>-<kind> name's last word (k3m9px-worker), as kindOfName in packages/config/src/kinds.ts reads it.
FACTORY = re.compile(r"^(?:(worker|reviewer|tester|runner|probe)-.|[23456789bcdfghjkmnpqrstvwxyz]{6}-(worker|reviewer|tester|runner|probe)$)")
FACTORY_KINDS = {"worker", "reviewer", "tester", "runner", "probe"}
_NAMES = None
# the dispatchers after the first, as DISPATCHER_SLOT_LABELS in packages/config/src/kinds.ts lists them
LATER_SLOTS = ("2", "3")


def session_kinds():
    """Each manager's set name and its kind: sessions.names, the dispatcher's with -2 and -3, then sessions.aliases, read once through setting.ts as
    spawn.sh reads them; a read that fails places none, as a fresh install's role words still do by name."""
    global _NAMES
    if _NAMES is None:
        names, aliases = {}, {}
        bun = shutil.which("bun") or os.path.expanduser("~/.bun/bin/bun")
        setting = os.path.join(os.path.dirname(os.path.dirname(CODE)), "packages", "scripts", "src", "playground", "setting.ts")
        try:
            r = subprocess.run([bun, "--no-env-file", setting, "sessions.names", "sessions.aliases"], capture_output=True, text=True, timeout=30)
            if r.returncode == 0:
                names, aliases = (json.loads(line) for line in r.stdout.splitlines()[:2])
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
        names = names or {k: k for k in ("builder", "dispatcher", "ops", "planner")}
        _NAMES = {**{v: k for k, v in names.items()}, **{f"{names['dispatcher']}-{slot}": "dispatcher" for slot in LATER_SLOTS}, **aliases}
    return _NAMES


def named_kind(name):
    return session_kinds().get(name)


def dispatcher_name():
    return next(n for n, k in session_kinds().items() if k == "dispatcher")


# PG-1644: a manager's or the dispatcher's <id>-<kind> name, which places by its last word with no roster row, as today's names do.
MANAGER_NAME = re.compile(r"^[23456789bcdfghjkmnpqrstvwxyz]{6}-(builder|dispatcher|ops|optimizer|planner)$")
# a lead is known by its roster kind first, so a manager respawned under a new name is one at once; notify.sh resolves a kind word
# (builder, ops) to whoever holds that seat, so every line below goes to a kind rather than a name.
LEAD_KINDS = {"builder", "ops", "planner"}
LIMIT_DIALOG = re.compile(r"What do you want to do\?", re.I)
# a dialog with no numbered options (the folder-trust dialog, the MCP-server picker) is a ❯ line above one of these key hints; the input
# box's footer never holds them. Both come before Claude Code's SessionStart, so no hook reports them, and herdr reads the MCP picker as idle.
DIALOG_HINT = re.compile(r"Enter to confirm · Esc|Space to select · Esc|Esc to reject all")
# The factory's herdr servers: each name's socket is <dir>/<name>.sock beside one config.toml, reached through HERDR_SOCKET_PATH (the CLI's
# --session ignores it). A refused or missing socket is that server down, not a fault; `pane list` starts no server. The sockets follow HOME, never
# CLAUDE_CONFIG_DIR, as ops-herdr puts them (herdrDir in packages/env/src/data-dir.ts), so every Claude login reads the same servers.
# herdr runs by the copy ops-herdr installs and pins, under the data folder of HOME alone (herdrPath in packages/scripts/src/ops-herdr/pin.ts).
HERDR = os.environ.get("HERDR_BIN_PATH") or os.path.expanduser("~/.playground/bin/herdr")
HERDR_DIR = os.environ.get("PLAYGROUND_HERDR_DIR") or os.environ.get("DESK_HERDR_DIR") or os.path.expanduser("~/.playground/herdr")
HERDR_SESSIONS = [n for n in (os.environ.get("PLAYGROUND_HERDR_SESSIONS") or os.environ.get("DESK_HERDR_SESSIONS") or "playground,playground-probes").split(",") if n]


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def log(line):
    with open(os.path.join(HERE, "unstick.log"), "a") as f:
        f.write(f"{now()} {line}\n")
    if ONCE:
        print(line)


def herdr(server, args, timeout=20):
    env = os.environ | {"HERDR_CONFIG_PATH": os.path.join(HERDR_DIR, "config.toml"), "HERDR_SESSION": server, "HERDR_SOCKET_PATH": os.path.join(HERDR_DIR, f"{server}.sock")}
    r = subprocess.run([HERDR, *args], capture_output=True, text=True, timeout=timeout, env=env)
    if r.returncode:
        raise RuntimeError(f"herdr {' '.join(args[:2])}: {(r.stderr or r.stdout).strip()[:120]}")
    return r.stdout


def roster_kinds():
    """Each roster name's kind; empty when the roster does not read."""
    try:
        agents = json.load(open(os.path.join(LW, "roster.json"))).get("agents") or []
        return {a["name"]: a["kind"] for a in agents if isinstance(a, dict) and isinstance(a.get("name"), str) and isinstance(a.get("kind"), str)}
    except Exception:
        return {}


def kind_of(name, kinds=None):
    """A session's kind, its roster entry's first (a lead may hold any name the roster gives its kind), else its name's, as kindOf in
    packages/config/src/kinds.ts reads it; the roster is read when no kinds are given."""
    return (roster_kinds() if kinds is None else kinds).get(name) or kind_of_name(name)


def is_lead(name, kinds):
    return (kinds.get(name) or manager_kind_of_name(name) or named_kind(name)) in LEAD_KINDS


def manager_kind_of_name(name):
    m = MANAGER_NAME.match(name)
    return m.group(1) if m else None


def notify(text, to="dispatcher"):
    subprocess.run([os.path.join(CODE, "notify.sh"), "unstick", text], env=os.environ | {"NOTIFY_TO": to}, capture_output=True, timeout=30)


STUCK_ALERT = os.path.join(os.path.dirname(os.path.dirname(CODE)), "packages", "scripts", "src", "stuck-alert.ts")
PROMPT = os.path.join(os.path.dirname(STUCK_ALERT), "playground", "prompt.ts")


def alert_to(name, transcript):
    """Who hears of a session's block: its manager, by the one table the session-state hook's alert reads (managerFor in
    packages/scripts/src/stuck-alert.ts, PG-2184): a probe's spawner (its brief's "Report to <name> with SendMessage", spawn.sh), a worker's
    or runner's lead, a lead's own to the dispatcher, as is one whose manager is down; the dispatcher when the table names none or cannot run."""
    bun = shutil.which("bun") or os.path.expanduser("~/.bun/bin/bun")
    try:
        r = subprocess.run([bun, "--no-env-file", STUCK_ALERT, "manager", name, transcript or ""], capture_output=True, text=True, timeout=20)
        to = r.stdout.strip()
        if re.fullmatch(r"[a-z0-9-]+", to):
            return to
    except (OSError, subprocess.TimeoutExpired):
        pass
    return "dispatcher"


def prompt_answer(name, sid, lines):
    """How the manager answers a permission prompt read off the screen (answerOf in packages/scripts/src/playground/prompt.ts): `playground picker` by
    the key of the waiting call the prompt shows, a subagent's included, so a prompt whose hook record a later Stop replaced still gets a key; else
    the one route left, a close and a resume of its herdr pane's session. "" when the table cannot run."""
    bun = shutil.which("bun") or os.path.expanduser("~/.bun/bin/bun")
    try:
        r = subprocess.run([bun, "--no-env-file", PROMPT, "answer", name, sid or ""], input="\n".join(lines), capture_output=True, text=True, timeout=20)
        return r.stdout.strip() if r.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def hook_owned(sid):
    """True when the session's own session-state hook recorded it as stuck or failed, so that hook has told its manager."""
    try:
        rec = json.load(open(os.path.join(LW, "session-state", f"{sid}.json")))
        return rec.get("state") in ("stuck", "failed")
    except (OSError, ValueError, AttributeError):
        return False


def moving(now_t=None):
    """The dispatcher an account move runs from, while move.json in the state folder names one (`to`) and its `until` (ISO 8601 with a zone)
    is still ahead; else None (dispatcher, 18 Oct: about 50 limit alerts every 10 minutes would bury the leads while dispatcher-2 resumes every
    stopped session). A move.json that does not read is logged, so a bad file shows rather than letting the full flood out unseen."""
    path = os.path.join(HERE, "move.json")
    if not os.path.exists(path):
        return None
    try:
        move = json.load(open(path))
        until = datetime.datetime.fromisoformat(move["until"].replace("Z", "+00:00"))
        if until.tzinfo is None:
            raise ValueError("until has no zone")
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        log(f"move.json does not read ({e}); no move")
        return None
    to = move.get("to")
    if not (isinstance(to, str) and re.fullmatch(r"[a-z0-9-]+", to)):
        log(f"move.json names no session in to ({to!r}); no move")
        return None
    return to if (now_t or time.time()) < until.timestamp() else None


def held_for_move(kind, mover):
    """Whether a block's own alert waits for the move's summary: a limit block while a move runs."""
    return bool(mover) and kind in LIMIT_KINDS


def move_summary(blocks):
    """One line for the move's dispatcher: how many sessions the usage limit holds, then every other block by session and kind, then the
    limit sessions' names last, so notify.sh's 400-character cut trims only those names."""
    limits = sorted(b["name"] for b in blocks.values() if b["kind"] in LIMIT_KINDS)
    others = sorted(f"{b['name']} ({b['kind']})" for b in blocks.values() if b["kind"] not in LIMIT_KINDS)
    line = f"{len(limits)} session{'' if len(limits) == 1 else 's'} blocked on the usage limit. "
    line += f"Blocked for another reason: {', '.join(others)}." if others else "Nothing blocked for another reason."
    return line + (f" On the limit: {', '.join(limits)}" if limits else "")


def limit_targets(name, transcript):
    """Who hears of a session at its usage limit: a probe's spawner alone, since the capped account's own line names every session on it to the builder and ops (issue 1457)."""
    return [alert_to(name, transcript)] if kind_of(name) == "probe" else []


def most_room(skip):
    """The account with the most of its week left in usage.json's accounts map, the readings login-flip picks from (a week past its reset
    counts as 0), other than skip, as (account, week %); None when none is under 100%."""
    best = None
    for acct, a in own_accounts().items():
        if acct == skip or not isinstance(a, dict):
            continue
        week, reset = a.get("week"), a.get("weekReset")
        if isinstance(reset, (int, float)) and time.time() >= reset:
            week = 0
        if isinstance(week, (int, float)) and week < 100 and (best is None or week < best[1]):
            best = (acct, week)
    return best


def limit_alert(name, line, transcript=None):
    """A session at its usage limit goes to its spawner when it is a probe; the capped account's own line (capped_alert) names every session
    on it to the builder and ops, since the owner does not slow down at a limit. The script takes no option on the dialog: a key other than Escape is not its to press (**voice**)."""
    target = most_room(session_account(name))
    move = f"Most room: {target[0]} (week {target[1]:g}%)" if target else "No account in usage.json's accounts has room"
    msg = f"{name} is at its usage limit and is not continuing: {line}. {move}; decide its next step now (another account through spawn.sh close, then spawn.sh resume --account, a reviewer or tester adding --pr with the PRs its roster row lists, read before the close)."
    for to in limit_targets(name, transcript):
        notify(msg, to=to)


def escape(s, name, why):
    """Press Escape in one session's own herdr pane; log every attempt with herdr's answer, and alert the session's manager when herdr refuses it."""
    try:
        r = subprocess.CompletedProcess([], 0, herdr(s["herdr"], ["pane", "send-keys", s["pane"], "esc"]), "")
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as e:
        r = subprocess.CompletedProcess([], 1, "", str(e))
    answer = " ".join((r.stdout + r.stderr).split())[:200] or "no output"
    log(f"{name}: Escape for {why} through herdr: exit {r.returncode}: {answer}")
    if r.returncode:
        notify(f"ops-unstick: herdr refused the Escape on {name} ({why}): {answer}", to=alert_to(name, s.get("transcript_path")))
        return False, answer
    return True, answer


def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, TypeError, ValueError):
        return False


def name_of(s):
    try:
        reg = json.load(open(os.path.join(os.environ.get("CLAUDE_CONFIG_DIR", os.path.expanduser("~/.claude")), "sessions", f"{s['pid']}.json")))
        if reg.get("name"):
            return reg["name"]
    except (OSError, ValueError, KeyError):
        pass
    args = s.get("launch_arguments") or []
    for i, a in enumerate(args[:-1]):
        if a in ("-n", "--name"):
            return args[i + 1]
    return f"session {s['session_id'][:8]}"


def herdr_sessions():
    """Every pane on the factory's herdr servers whose foreground process is claude, as the cycle reads it: its surface is
    `herdr:<server>:<pane id>`, the form the Dashboard is to read, its argv stands for the launch arguments, and the registry entry at its pid,
    once SessionStart wrote one, gives the session id and transcript."""
    cfg = os.environ.get("CLAUDE_CONFIG_DIR", os.path.expanduser("~/.claude"))
    out = []
    for server in HERDR_SESSIONS:
        if os.path.exists(os.path.join(HERDR_DIR, f"{server}.sock")):
            out += herdr_panes(server, cfg)
    return out


def herdr_panes(server, cfg):
    try:
        panes = json.loads(herdr(server, ["pane", "list"])).get("result", {}).get("panes", [])
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
        return []
    out = []
    for p in panes:
        try:
            info = json.loads(herdr(server, ["pane", "process-info", "--pane", p["pane_id"]]))["result"]["process_info"]
        except (OSError, RuntimeError, ValueError, KeyError, subprocess.TimeoutExpired):
            continue
        proc = next((x for x in info.get("foreground_processes", []) if x.get("name") == "claude"), None)
        if not proc:
            continue
        pid = str(proc["pid"])
        try:
            sid = json.load(open(os.path.join(cfg, "sessions", f"{pid}.json"))).get("sessionId")
        except (OSError, ValueError):
            sid = None
        found = glob.glob(os.path.join(cfg, "projects", "*", f"{sid}.jsonl")) if sid else []
        surface = f"herdr:{server}:{p['pane_id']}"
        out.append({"herdr": server, "launch_arguments": proc.get("argv"), "pane": p["pane_id"], "pid": pid, "session_id": sid or surface, "surface_id": surface,
                    "transcript_path": found[0] if found else None, "workspace_id": p.get("workspace_id") or ""})
    return out


def screen(s):
    text = herdr(s["herdr"], ["pane", "read", s["pane"], "--source", "visible"])
    return [l for l in text.splitlines()][-BOTTOM:]


def blocked(lines):
    """A prompt counts only as a live menu: its question within the bottom 15 lines and a selected numbered option (❯ 1.) below it, with no
    spinner still running; a transcript line quoting the question has no menu under it. /login has no menu, so it must sit in the last 8."""
    tail = lines[-15:]
    if any("esc to interrupt" in l for l in tail):
        return None, ""
    if any(re.search(r"Please run /login|Invalid API key|OAuth token (has )?expired", l, re.I) for l in lines[-8:]):
        return "login", next(l.strip() for l in lines[-8:] if re.search(r"/login|API key|OAuth", l, re.I))[:100]
    # a menu's selected first option has a second option within the next 3 lines, and no input-box rule right above it (a draft typed there)
    menu = next((i for i, l in enumerate(tail) if re.match(r"^\s*[│ ]*❯\s*1\.", l)
                 and any(re.match(r"^\s*[│ ]*\s*2\.", m) for m in tail[i + 1:i + 4])
                 and not (i and re.match(r"^\s*─{3,}", tail[i - 1]))), None)
    if menu is None:
        hint = next((i for i, l in enumerate(tail) if DIALOG_HINT.search(l)), None)
        if hint is None or not any(re.match(r"^\s*[│ ]*[↓↑ ]*❯", l) for l in tail[max(0, hint - 12):hint]):
            return None, ""
        menu = hint
    above = tail[: menu + 1]
    for kind, rx in KINDS:
        hit = next((l.strip() for l in above if rx.search(l)), None)
        if hit:
            return kind, hit[:100]
    return "picker", next((l.strip() for l in reversed(above[:-1]) if l.strip()), "a numbered menu")[:100]


def room(name):
    """Whether the session's own account has room, with why: the account session_account() names, judged by its newest usage file
    (the optimizer sat on one account at 100% of its week while another had room, and its dialog was escaped; a hand list of
    sessions on the other account drifted from the resume records). Every file counts as fresh for 15 minutes, where spawn.sh trusts
    another login's for 60, so a doubtful reading leaves the dialog up."""
    acct = session_account(name)
    if acct == "glm":
        return False, "a GLM session, which no usage file reads"
    u = readings().get(acct)
    if not u:
        week = ((own_accounts().get(acct) or {}) if acct else {}).get("week")
        return False, f"no fresh usage file reads {acct} (usage.json's accounts: 7d {week}%)" if isinstance(week, (int, float)) else "no usage file reads " + (acct or "this machine's own login")
    try:
        fresh = time.time() - calendar.timegm(time.strptime(u["writtenAt"], "%Y-%m-%dT%H:%M:%SZ")) < 900
        used = {label: (u["rate_limits"].get(w) or {}).get("used_percentage") for label, w in (("5h", "five_hour"), ("7d", "seven_day"))}
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        return False, f"{acct}'s usage file unreadable ({type(e).__name__})"
    used = {label: pct for label, pct in used.items() if isinstance(pct, (int, float))}
    ok = fresh and "7d" in used and all(pct < 100 for pct in used.values())
    return ok, f"{acct}: " + ", ".join(f"{label} {pct}%" for label, pct in used.items())


def own_accounts():
    """usage.json's accounts map, each account's week as login-flip reads it; {} when it does not read."""
    try:
        accounts = json.load(open(os.path.join(LW, "usage.json"))).get("accounts")
    except (OSError, ValueError, AttributeError):
        return {}
    return accounts if isinstance(accounts, dict) else {}


def ago(t):
    m = int((time.time() - t) // 60)
    return f"{m}m" if m < 60 else f"{m // 60}h{m % 60:02d}m"


def held_at(f, key):
    """The time held-prs.json's `since` or `until` map gives its "*" line, else None."""
    try:
        return calendar.timegm(time.strptime(f[key]["*"][:19], "%Y-%m-%dT%H:%M:%S"))
    except (KeyError, TypeError, ValueError):
        return None


def held_prs(repo):
    """The repo's PR numbers held-prs.json holds, with "*" while a floor-wide hold or the repo's own "<repo>#*" line stands, read as heldOf in packages/scripts/src/pr-merge/held.ts reads it (focus's "*" lapses at its `until`, a ship's freeze 4 hours after its `since`); none when it does not read, so the stall line still goes."""
    try:
        f = json.load(open(os.environ.get("PLAYGROUND_HELD_PRS") or os.path.join(OPS, "report", "held-prs.json")))
        star = f["held"].get("*")
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return set()
    held = {k[len(repo) + 1:] for k in f["held"] if k.lower().startswith(f"{repo.lower()}#")}
    until, since = held_at(f, "until"), held_at(f, "since")
    focus_over = str(star).endswith(" has focus: every merge waits until focus ends") and until is not None and time.time() >= until
    freeze_over = str(star).endswith(" ships: canary is frozen until its tag lands") and since is not None and time.time() - since >= 4 * 3600
    return held | ({"*"} if "*" in f["held"] and not (focus_over or freeze_over) else set())


def stall(live, state):
    newest = 0.0
    for s in live:
        p = s.get("transcript_path")
        try:
            newest = max(newest, os.path.getmtime(p)) if p else newest
        except OSError:
            pass
    if not newest or time.time() - newest < STALL:
        state.pop("stall", None)
        return None
    try:
        q = json.load(open(os.path.join(LW, "merge-queue.json"))).get("queue", [])
    except (OSError, ValueError):
        q = []
    prs = [str(i.get("pr")) for i in q if i.get("pr")]
    # gh waits while ops-tick's gh-auth beat reads it failed, since every gh start reaches a locked keyring; one log line per outage, the flag cleared whenever gh reads, an empty queue's run included
    down = gh_down()
    if not down:
        state.pop("ghDown", None)
    if not prs:
        return None
    if down:
        if not state.get("ghDown"):
            log(f"stall check waits: gh unreachable: {down}")
        state["ghDown"] = True
        return None
    repo = setting("factory.repo")
    r = subprocess.run(["gh", "pr", "list", "--repo", repo, "--state", "open", "--json", "number,isDraft", "--jq", ".[] | select(.isDraft | not) | .number"], capture_output=True, text=True, timeout=60)
    held = held_prs(repo)
    open_prs = [p for p in prs if p in r.stdout.split() and "*" not in held and p not in held]
    if not open_prs:
        return None
    last = state.get("stall", 0)
    if time.time() - last >= REALERT:
        state["stall"] = time.time()
        msg = f"stall: no factory session has taken a turn in {ago(newest)} while the merge queue holds open PRs that are neither drafts nor held ({', '.join('#' + p for p in open_prs[:8])})"
        notify(msg, to="builder")  # the merge-queue idle alarm is the builder's to clear, not dispatcher's
        log(msg)
    return f"stall {ago(newest)}"


# dispatcher, 8 Oct (load 80 on 15 cores, the dashboard 5.7s): at most 2 heavy jobs at once (3 while slot 3 is open). A heavy job is a full suite, a
# build or type check, or a dev stack other than the live dashboard's. slot_alerts says which of them raise the outside-slot alert.
HEAVY = re.compile(r"(NODE_ENV=test bun test|(^|/)bun test tests|bun run test(:skills)?\b|turbo run (build|check-types)|api/hono/src/bin/dev\.ts)")
# the program itself must be bun, node, turbo, tsc or next: a shell whose argv merely holds the words (Claude Code's Bash wrapper, `zsh -c ... eval '<command>'`) is never a job (builder, 8 Oct)
HEAVY_PROGRAM = re.compile(r"^(\S*/)?(bun|node|turbo|tsc|next)(\s|$)")
# run-slot.sh as ps shows it, run by a shell or by its own shebang
RUN_SLOT = re.compile(r"^((\S*/)?(ba|z)?sh\s+)?(\S*/)?run-slot\.sh(\s|$)")
# precommit:light runs outside the slots by rule (scripts/ops/README.md) and its checks (trace-count's test, and env-keys' one-package build, which takes the commit slot when turbo has work for it) take seconds, so nothing under it is a job or counts toward the cap
PRECOMMIT_LIGHT = re.compile(r"^(\S*/)?bun\s+(\S*/)?packages/scripts/src/precommit-light\.ts(\s|$)")

# a commit's test steps that take no slot, the runs LIGHT in packages/scripts/src/commit-slot.ts names, which its test holds this to: each is no job only as commit-slot.ts's own child, its whole command matched, so one more file or another script above it still alerts
LIGHT_STEPS = (
    "bun run test:file tests/AGENTS.test.ts",
    "bun run test:file tests/cmux.test.ts tests/shell-read-redirect.test.ts",
    "bun run test:file tests/no-raw-delete.test.ts",
    "bun run test:file tests/packages/scripts/src/trace-count/count.test.ts",
    "bun run test:file tests/packages/scripts/src/verify/dashboard-map.test.ts",
    "bun run test:file tests/packages/scripts/src/workflow-runners.test.ts",
    "bun run test:file tests/web/next/src/native-title.test.ts",
)
LIGHT_STEP = re.compile(r"^(\S*/)?bun --no-env-file packages/scripts/src/commit-slot\.ts (" + "|".join(map(re.escape, LIGHT_STEPS)) + r")\s*$")


ORGS = None


def org_owners():
    """The GitHub orgs ext.links guards, lowercase, whose folders in the home folder hold a company's checkouts; read once a process, none when the reader cannot answer."""
    global ORGS
    if ORGS is None:
        try:
            ORGS = setting("--guarded-orgs")
        except SystemExit:
            ORGS = []
    return ORGS


# every slot run-slot.sh takes, in its clear-stale list's order, the CPU slots first as its holders lists them, which tests hold these to; each model slot is found by its name
CPU_SLOTS = ("run-slot", "run-slot-2", "run-slot-3", "run-slot-4", "run-slot-5", "run-slot-6")
SLOTS = (*CPU_SLOTS, "run-slot-commit", "run-slot-clone", "run-slot-quick")


def slot_names():
    try:
        models = sorted({m.group(1) for m in (re.match(r"^(run-slot-model-[0-9]+)(\.holder)?$", f) for f in os.listdir(OPS)) if m})
    except OSError:
        models = []
    return [*SLOTS, *models]


def heavy_jobs(rows=None):
    if rows is None:
        rows = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,command="], capture_output=True, text=True, timeout=20).stdout.splitlines()
    parent, cmds = {}, {}
    for line in rows:
        parts = line.split(None, 2)
        if len(parts) == 3 and parts[0].isdigit():
            parent[parts[0]], cmds[parts[0]] = parts[1], parts[2]
    holders = set()
    for name in slot_names():
        try:
            if os.path.isdir(os.path.join(OPS, name)):
                holders.add(open(os.path.join(OPS, name + ".holder")).read().split()[1])
        except (OSError, IndexError):
            pass
    # owners is the parent of every run-slot.sh, holding (the holder is run-slot.sh's own pid) or still waiting (it writes no holder, and the commit lane leaves no ticket either), so `pid in owners` counts a run that started run-slot.sh, never one that merely shares an ancestor with it
    owners = {parent[p] for p, c in cmds.items() if RUN_SLOT.match(c) and p in parent}
    # bare is every pid above a heavy process with no run-slot.sh between them, so a run that also runs a suite itself beside its run-slot.sh child never reads as inside
    bare = set()
    for p, c in cmds.items():
        if HEAVY.search(c) and HEAVY_PROGRAM.match(c):
            pp = parent.get(p)
            while pp and pp not in ("0", "1") and pp not in bare and not RUN_SLOT.match(cmds.get(pp, "")):
                bare.add(pp)
                pp = parent.get(pp)
    jobs, seen = [], set()
    for pid, cmd in cmds.items():
        if not HEAVY.search(cmd) or not HEAVY_PROGRAM.match(cmd):
            continue
        chain, p = [], parent.get(pid)
        while p and p not in ("0", "1") and len(chain) < 40:
            chain.append(p)
            p = parent.get(p)
        # one job per tree: skip a heavy process whose ancestor is itself a heavy process already counted
        if any(a in cmds and HEAVY.search(cmds[a]) for a in chain):
            continue
        if LIGHT_STEP.match(cmd) or any(PRECOMMIT_LIGHT.match(cmds.get(a, "")) for a in chain):
            continue
        cwd = subprocess.run(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"], capture_output=True, text=True, timeout=10).stdout
        # a self-hosted runner's CI job runs the workflow's own steps, so it takes no run slot; it still counts toward the cap
        if "/mac-runners/" in cwd or any("/mac-runners/" in cmds.get(a, "") for a in chain):
            if ("mac-runner", "ci job") not in seen:
                seen.add(("mac-runner", "ci job"))
                jobs.append({"inside": False, "kind": "ci job", "pid": pid, "where": "mac-runner"})
            continue
        m = re.search(r"worktrees/([A-Za-z0-9._-]+)", cwd + " " + cmd) or next((o for o in (re.search(rf"/{re.escape(org)}/([A-Za-z0-9._-]+)", cwd + " " + cmd, re.I) for org in org_owners()) if o), None)
        where = m.group(1) if m else "?"
        if where in ("canary", "desk") and "dev.ts" in cmd:
            continue  # the live dashboard's own stack (its worktree read canary before the dashboard one)
        kind = "dev stack" if "dev.ts" in cmd else "suite"
        # inside a slot when the slot's holder is one of its ancestors, or the run itself started run-slot.sh (holding or waiting) and runs no heavy step outside it, as commit-slot.ts's pre-commit and pre-push hold run-slot as a child
        inside = bool(holders & set(chain)) or (pid in owners and pid not in bare)
        # one job per worktree, kind and slot state, so a run inside a slot never hides a bare one in the same worktree
        if (where, kind, inside) in seen:
            continue
        seen.add((where, kind, inside))
        jobs.append({"inside": inside, "kind": kind, "pid": pid, "where": where})
    return jobs


# the cap is one per CPU slot held or open now, which run-slot.sh's `slots` counts by its own load rules and off-switches; a read that fails allows 4, whatever slots.lanes gives, so the pass's outside-slot alerts still go
def heavy_cap():
    try:
        out = subprocess.run(["bash", os.path.join(CODE, "run-slot.sh"), "slots"], env=os.environ | {"RUN_SLOT_OPS": OPS}, capture_output=True, text=True, timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        out = ""
    if out.isdigit():
        return int(out)
    log(f"run-slot.sh slots gave no count ({out!r}), so the heavy-job cap reads 4")
    return 4


def proc_where(pid):
    """the folder and the first 80 characters of the command of a process, read as the alert is made, with NAME=value words dropped; empty when it is gone"""
    try:
        cmd = subprocess.run(["ps", "-p", pid, "-o", "command="], capture_output=True, text=True, timeout=10).stdout.strip()
        cwd = subprocess.run(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
    folder = next((l[1:] for l in cwd.splitlines() if l.startswith("n")), "")
    words = " ".join(w for w in cmd.split() if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", w))[:80]
    return ", ".join(x for x in (f"in {folder}" if folder else "", f"running {words}" if words else "") if x)


def slot_alerts(jobs, cap, at):
    """outside-slot for a suite or build that holds no slot: a run counts as holding the slot when the slot's holder is one of its ancestors, or the run itself started run-slot.sh, holding or still waiting, and runs no
    heavy step outside it, as commit-slot.ts's pre-commit and pre-push hold run-slot as a child; a dev stack holds no slot (run-slot refuses `bun run dev`) and a self-hosted runner's CI job takes none, so neither raises one, but each still counts toward the cap."""
    alerts = []
    for j in jobs:
        if not j["inside"] and j["kind"] not in ("ci job", "dev stack"):
            where = proc_where(j["pid"])
            alerts.append({"at": at, "kind": "outside-slot", "line": f"a {j['kind']} runs outside the run slots (pid {j['pid']}{', ' + where if where else ''}); use run-slot.sh", "name": j["where"], "since": at})
    # run-slot already holds the suites inside it to the slots it opens, so only the jobs outside it count toward the cap (issue 3556: six suites in four slots read as 6 heavy jobs at cap 2)
    outside = [j for j in jobs if not j["inside"]]
    if len(outside) > cap:
        alerts.append({"at": at, "kind": "heavy-jobs", "line": f"{len(outside)} heavy jobs outside run-slot at once (cap {cap}): " + ", ".join(f"{j['where']} {j['kind']}" for j in outside), "name": "machine", "since": at})
    return alerts


# Claude Code now waits out a usage limit by itself ("Usage limit reached · continuing automatically at 12:20am"), so there is no dialog to
# clear; a session still showing the limit line more than 2 minutes past the reset time printed on it is stuck, and dispatcher or the Builder nudges it.
# Before that reset the line is a usage-limit block, its date printed as "resets Dec 14, 8:30pm" since December and "resets Oct 20 at 9:30pm" before (18 Oct: the old form sat unseen on 5 sessions).
LIMIT_LINE = re.compile(r"(Usage limit reached|hit your [\w -]*?limit)[^\n]*?resets? (?:at )?(?:([A-Z][a-z]{2,8}) (\d{1,2})(?:,? at|,) )?(\d{1,2}(?::\d\d)?\s*[ap]m)", re.I)


LIVE_SECONDS = 60


def transcript_live(s, now=None):
    """True when the session's transcript was written in the last LIVE_SECONDS: a session at work is not stuck, whatever its scrollback shows
    (13 Oct: dispatcher, working normally, read as usage-limit-stuck from an old limit line, which held the owner's queued message as a picker)."""
    p = s.get("transcript_path")
    try:
        return bool(p) and (now or time.time()) - os.path.getmtime(p) < LIVE_SECONDS
    except OSError:
        return False


def limit_line(lines):
    """The limit line and how far past its printed reset it is, in seconds (negative before it), when the screen still shows it and no turn runs;
    else None. A reset with no date is that clock time within 12 hours ahead, or a weekly limit's from an hour gone to 23 ahead ("resets
    7:30pm" read at 02:10 was that evening's, and a gone reset reads as gone for the escape, which fires 2 minutes past); one with a date is
    that date this year, moved a year when that puts it over half a year away."""
    import datetime as _dt
    tail = "\n".join(lines[-12:])
    if re.search(r"Usage limit reset|esc to interrupt", tail):
        return None
    m = None
    for m in LIMIT_LINE.finditer(tail):
        pass
    if not m:
        return None
    raw = m.group(4).replace(" ", "").lower()
    try:
        t = _dt.datetime.strptime(raw, "%I:%M%p" if ":" in raw else "%I%p").time()
        now = _dt.datetime.now()
        day = _dt.datetime.strptime(f"{now.year} {m.group(2)[:3]} {m.group(3)}", "%Y %b %d") if m.group(2) else None
    except ValueError:
        return None
    if day:
        at = _dt.datetime.combine(day.date(), t)
        if at - now > _dt.timedelta(days=183):
            at = at.replace(year=now.year - 1)
        elif now - at > _dt.timedelta(days=183):
            at = at.replace(year=now.year + 1)
    else:
        at = _dt.datetime.combine(now.date(), t)
        if "week" in m.group(1).lower():
            if at - now > _dt.timedelta(hours=23):
                at -= _dt.timedelta(days=1)
            elif now - at > _dt.timedelta(hours=1):
                at += _dt.timedelta(days=1)
        elif at - now > _dt.timedelta(hours=12):
            at -= _dt.timedelta(days=1)
    return m.group(0).strip()[:100], (now - at).total_seconds()


def read_block(lines, s):
    """The screen's block, its line and its limit line (limit_line's pair, or None), plus the compaction it shows or None: a live menu first,
    else a limit line before its reset is a usage-limit block ("⎿ You've hit your weekly limit · resets Oct 20 at 9:30pm" sat unseen on 5 sessions);
    the compaction is "Compacting conversation" with its spinner's ↓ N and whether a hang sits above it (a compaction that hangs is not one of the KINDS, since blocked() bails on its "esc to interrupt" footer)."""
    kind, line = blocked(lines)
    stuck = None if kind else limit_line(lines)
    if stuck and transcript_live(s):
        stuck = None  # the limit line is old scrollback: the session wrote a transcript line in the last minute (dispatcher, 13 Oct)
    if stuck and stuck[1] <= 120:
        kind, line = "usage-limit", stuck[0]  # paused on the limit until its reset
    return kind, line, stuck, compaction(lines)


def compaction(lines):
    """The compaction the screen shows or None: the "Compacting conversation" line, its spinner's ↓ N (frozen when the compaction stalls), and
    whether a "Prompt is too long" or invalid_request stop sits above it. A hang is alerted on first sight, since the hung one on 2026-11-19 ran
    shorter than a healthy compaction, so wall-clock alone cannot tell it apart from one that is just still working."""
    idx = next((i for i in range(len(lines) - 1, -1, -1) if COMPACT.search(lines[i])), None)
    if idx is None:
        return None
    tick = next((TOKEN_RE.search(l) for l in lines[idx:] if TOKEN_RE.search(l)), None)
    stopped = any(STOP.search(l) for l in lines[:idx])
    return lines[idx].strip()[:100], tick_count(tick.group(1)) if tick else None, stopped


def tick_count(raw):
    """The spinner's ↓ N as one whole number, so a frozen count compares like for like: 1.8k and 1800 are the same."""
    val = float(raw[:-1]) if raw[-1].lower() in "kmb" else float(raw)
    return int(round(val * {"k": 1e3, "m": 1e6, "b": 1e9}.get(raw[-1].lower(), 1)))


def dialog_room(name, lines):
    """Whether to Escape the usage-limit dialog, with why: the account has room, or the reset the screen prints passed 2 minutes ago."""
    has_room, why = room(name)
    past = limit_line(lines)
    if not has_room and past and past[1] > 120:
        has_room, why = True, f"its reset ({past[0]}) passed {int(past[1] // 60)}m ago"  # dispatcher, 18 Oct: a stalled factory writes no fresh usage.json, so the printed reset decides; the api-stop path then sends the carry-on
    return has_room, why


# A file under ~/.claude/projects/*/memory/ other than the one-line MEMORY.md pointer and a note of a session the roster marks memory=on (ADR 0022) is memory a session wrote anyway: name it, its originSessionId and that session's name.
POINTER = "Learnings live in the playground repo; see AGENTS.md."


def memory_on():
    """The roster names whose row the memory trial put on (spawn.sh's memory=on); empty when the roster does not read."""
    try:
        agents = json.load(open(os.path.join(LW, "roster.json"))).get("agents") or []
        return {a["name"] for a in agents if isinstance(a, dict) and isinstance(a.get("name"), str) and a.get("memory") == "on"}
    except (AttributeError, OSError, ValueError):
        return set()


def memory_files():
    import glob as _glob
    cfg = os.environ.get("CLAUDE_CONFIG_DIR", os.path.expanduser("~/.claude"))
    names = {}
    for f in _glob.glob(os.path.join(cfg, "sessions", "*.json")):
        try:
            d = json.load(open(f))
            names[d.get("sessionId")] = d.get("name")
        except (OSError, ValueError):
            pass
    trial = memory_on()
    found = []
    for path in _glob.glob(os.path.join(cfg, "projects", "*", "memory", "*")):
        if not os.path.isfile(path):
            continue
        try:
            text = open(path, errors="replace").read()
        except OSError:
            continue
        if os.path.basename(path) == "MEMORY.md" and text.strip() == POINTER:
            continue
        m = re.search(r"originSessionId:\s*([0-9a-f-]{36})", text)
        sid = m.group(1) if m else None
        if sid and names.get(sid) in trial:
            continue
        rel = os.path.relpath(path, os.path.join(cfg, "projects"))
        found.append({"at": now(), "kind": "memory-file", "line": f"{rel} (originSessionId {sid or 'unknown'})", "name": names.get(sid) or (sid[:8] if sid else "unknown session"),
                      "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(os.path.getmtime(path)))})
    return found


# A turn that ends on "API Error: Server
# error mid-response" puts no prompt on screen, so the session sits idle with nothing to answer; read it from the transcript instead
API_IDLE = 120  # dispatcher, 18 Oct: worker-sharp-quill sat on "Connection lost mid-response"; resume after 2 minutes idle
API_ESCALATE = 600  # still idle 10 minutes after its resume line: its lead hears
LOGIN_ERROR = re.compile(r"Login expired|Please run /login|OAuth token (has )?expired|Invalid API key", re.I)


def kind_of_name(name):
    m = FACTORY.match(name)
    return (m.group(1) or m.group(2)) if m else None


def lead_of(name):
    kind = kind_of(name)
    if kind in ("worker", "reviewer", "tester"):
        return "builder"
    if kind == "runner":
        return "ops"
    if "dispatcher" in (named_kind(name), manager_kind_of_name(name)):
        later = any(name == dispatcher_in(slot) or (name.endswith(f"-{slot}") and named_kind(name[:-2]) == "dispatcher") for slot in LATER_SLOTS)
        return "dispatcher" if later else "builder"
    return "dispatcher"


def dispatcher_in(slot):
    """The dispatcher the roster seats in a later slot, by roster.ts who (dispatcherOf in packages/config/src/kinds.ts), else the dispatcher's name with the slot;
    it answers to the first dispatcher, while the first answers to the builder."""
    bun = shutil.which("bun") or os.path.expanduser("~/.bun/bin/bun")
    try:
        r = subprocess.run([bun, os.path.join(os.path.dirname(CODE), "roster.ts"), "who", "dispatcher", slot], capture_output=True, text=True, timeout=30)
        return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else f"{dispatcher_name()}-{slot}"
    except (OSError, subprocess.SubprocessError):
        return f"{dispatcher_name()}-{slot}"


def resume_owned(sid, error_at):
    """True when the session's own hooks recorded this stop, so ops-session-resume sends its line: a usage limit with its reset, a
    reset after the error line, whose carry-on comes from Claude Code itself when it announced its own continue in the transcript, and from
    ops-session-resume on every other limit; or a failed turn, its record written by the StopFailure hook at or after the error
    line. A record from an earlier stop (a session resumed without its --settings, so outside a playground checkout its hooks
    stop) leaves the line to this job."""
    import datetime as _dt
    parse = lambda t: _dt.datetime.fromisoformat(t.replace("Z", "+00:00"))
    try:
        rec = json.load(open(os.path.join(LW, "session-state", f"{sid}.json")))
        at = parse(error_at)
        if rec.get("state") == "failed":
            return parse(rec["at"]) >= at
        return rec.get("state") == "usage-limit" and parse(rec["resetsAt"]) > at
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


def quiet_for(path, now_t):
    """Seconds since the transcript's newest timestamped line that is not a `queue-operation`, which every message queued to the session
    writes, a stuck one's included; since the file changed when that line does not read, or the tail holds none. Raises OSError when
    the file cannot be read."""
    age = now_t - os.path.getmtime(path)
    if age >= QUIET_READ:
        return age
    with open(path, "rb") as f:
        f.seek(0, 2)
        f.seek(max(0, f.tell() - 65536))
        tail = f.read().decode(errors="replace").splitlines()
    for raw in reversed(tail):
        try:
            entry = json.loads(raw)
        except ValueError:
            return age
        if not isinstance(entry, dict):
            return age
        # Claude Code writes a group of lines with no timestamp (last-prompt, custom-title, mode and the like), often just after a tool call
        if entry.get("type") == "queue-operation" or "timestamp" not in entry:
            continue
        try:
            return now_t - datetime.datetime.fromisoformat(entry["timestamp"].replace("Z", "+00:00")).timestamp()
        except (AttributeError, TypeError, ValueError):
            return age
    return age


def api_error_stop(s, now_t):
    """(entry id, its text, idle seconds, "api" or "login") when the session's newest user or assistant entry is an API error line and its
    transcript has been quiet API_IDLE seconds; False when that entry ends a turn with no error; else None. A usage limit or a failed turn its
    hooks recorded is ops-session-resume's, so it is left out here. A login stop (LOGIN_ERROR) is left out of the resume lines, since a resume
    fails on the same login: it comes back as "login", for api_stop_alerts to tell the lead once."""
    p = s.get("transcript_path")
    try:
        idle = now_t - os.path.getmtime(p or "")
        if idle < API_IDLE:
            return None
        with open(p, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 262144))
            tail = f.read().decode(errors="replace").splitlines()
    except OSError:
        return None
    for raw in reversed(tail):
        try:
            d = json.loads(raw)
        except ValueError:
            continue
        if d.get("type") not in ("user", "assistant"):
            continue
        if d.get("type") != "assistant" or not d.get("isApiErrorMessage"):
            return False
        content = (d.get("message") or {}).get("content")
        text = " ".join(c.get("text", "") for c in content if isinstance(c, dict)) if isinstance(content, list) else str(content or "")
        flat = " ".join(text.split())
        limit = limit_line([flat])
        if limit and limit[1] <= 120:
            return None  # a usage limit before its reset, which the screen read holds as a usage-limit block; a resume line does nothing until then
        if resume_owned(s.get("session_id") or "", d.get("timestamp") or ""):
            return None
        return d.get("uuid") or d.get("timestamp"), flat[:120] or "API error", idle, "login" if LOGIN_ERROR.search(flat) else "api"
    return None


THRASH = "Autocompact is thrashing"


def api_stop_lines(name, text, idle):
    """The resume line and its lead's line for a session stopped on an API error, idle for the words idle; a stop on Claude Code's
    autocompact thrashing names its own fix in both, inside notify.sh's 400-character cut, since redoing the step that filled the context fills it again."""
    if text.startswith(THRASH):
        return (f"ops-unstick: your last turn stopped on autocompact thrashing and you have sat idle {idle} since: a read or a tool output was too large for your context. Carry on with small reads (Read with offset and limit, grep, head; Explore for a large one), and leave the output that filled it unread.",
                f"{name} stopped on autocompact thrashing and sat idle {idle}; ops-unstick sent it a resume line with small reads. If it thrashes again, start it fresh from its brief (api-error stop).")
    return (f"ops-unstick: your last turn ended on an API error ({text}) and you have sat idle {idle} since. Carry on from where you stopped: redo the step that failed.",
            f"{name} stopped on an API error ({text}) and sat idle {idle}; ops-unstick sent it a resume line (api-error stop).")


def api_stop_alerts(state, found, now_t):
    """Each stopped session gets one resume line through the relay (SendMessage, never a key: **voice**) and its lead is told once; still
    stopped on the same entry 10 minutes after the resume line, its lead is alerted once. Logged as its own kind, "api-error stop".
    A login stop gets no resume line and tells its lead alone once, off the alert list every manager's sweep reads; it stays told across new
    login errors until a turn ends with none (found's False), and a session not read this cycle keeps its mark."""
    prev, cur, out = state.get("api_stops", {}), {}, []
    told = {sid for sid in state.get("login_stops", []) if sid not in found}
    for sid, (name, stop) in found.items():
        if not stop:
            continue
        eid, text, idle, kind = stop
        if kind == "login":
            if sid not in state.get("login_stops", []):
                notify(f"{name}'s Claude login expired ({text}); a resume line fails on it, so none was sent. Sign it in from the \"Claude login expired\" card on its Dashboard page (login stop).", to=lead_of(name))
                log(f"{name}: login stop: {text}; {lead_of(name)} told")
            told.add(sid)
            continue
        e = prev.get(sid) if (prev.get(sid) or {}).get("entry") == eid else {"entry": eid, "name": name, "since": now_t - idle, "cycles": 0, "escalated": False, "sent": now_t}
        e["cycles"] += 1
        if e["cycles"] == 1:
            resume, lead = api_stop_lines(name, text, ago(e["since"]))
            notify(resume, to=name)
            notify(lead, to=lead_of(name))
            log(f"{name}: api-error stop, idle {ago(e['since'])}: {text}; resume line queued, {lead_of(name)} told")
        elif not e["escalated"] and now_t - e.get("sent", now_t) >= API_ESCALATE:
            e["escalated"] = True
            notify(f"{name} is still idle after an API-error stop ({text}), {ago(e['since'])} in all; the resume line did not take. Resume it by SendMessage or respawn it (api-error stop).", to=lead_of(name))
            log(f"{name}: api-error stop still idle 10 minutes after its resume line; {lead_of(name)} alerted")
        cur[sid] = e
        out.append({"at": now(), "kind": "api-error stop", "line": text, "name": name, "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(e["since"]))})
    state["api_stops"], state["login_stops"] = cur, sorted(told)
    return out


# dispatcher, 15 Oct: worker-sure-note's harness held run-slot-3 at 0% CPU for 35 minutes after it moved on; a holder whose run used under
# SLOT_IDLE_CPU seconds of CPU in SLOT_IDLE seconds is flagged to the builder once; the CPU of a container started since the slot was taken counts toward it
SLOT_IDLE, SLOT_IDLE_CPU = 900, 2.0
# PG-731: a bun install downloads at near 0% CPU for up to about 31 minutes, and macOS's ps reports no I/O to tell it is moving, so a tree with a bun install process running (its own command, not a wrapper's argv) waits SLOT_IDLE_INSTALL instead
SLOT_IDLE_INSTALL = 2700
INSTALL = re.compile(r"^(?:\S*/)?bun\s+(?:add|i|install)(?:\s|$)")
# a docker client in a slot's tree runs its work in containers outside the tree, so the containers started since the slot was taken (a slot build's builder container included) add their CPU time to the tree's; a build on docker's default builder has no container and reads by its tree alone
DOCKER_VALUE_OPTIONS = {"-H", "--host", "-c", "--context", "--config", "-l", "--log-level", "-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory", "--ansi", "--parallel", "--progress", "--builder", "--tlscacert", "--tlscert", "--tlskey"}
docker_down = []


def docker_client(command):
    """True for a docker run, compose up or compose run and an image build: the verb after the options and their values, `docker compose -f a.yml run web` and `docker --context c run x` included"""
    words = command.split()
    if not words or not re.match(r"^(?:\S*/)?docker$", words[0]):
        return False
    verb, i = "", 1
    while i < len(words):
        w = words[i]
        if w.startswith("-"):
            i += 2 if w in DOCKER_VALUE_OPTIONS else 1
            continue
        verb = w
        if w not in ("compose", "buildx", "container", "image"):
            break
        i += 1
    return verb in ("build", "run", "up")


def docker_out(args):
    try:
        r = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=20)
        if r.returncode == 0:
            return r.stdout
        why = f"exit {r.returncode}"
    except (OSError, subprocess.SubprocessError) as e:
        why = type(e).__name__
    if not docker_down:
        docker_down.append(why)
        log(f"slot-idle: docker gave no answer ({why}), so a slot with a docker client reads by its process tree alone")
    return None


def container_cpu(since):
    """The CPU time of the running containers started at or after `since` (epoch seconds) and their process ids as box:<pid>, or None when docker does not answer"""
    listed = docker_out(["ps", "-q"])
    if listed is None:
        return None
    ids = listed.split()
    if not ids:
        return 0.0, []
    started = docker_out(["inspect", "-f", "{{.Id}} {{.State.StartedAt}}", *ids])
    if started is None:
        return None
    total, pids = 0.0, []
    for line in started.splitlines():
        parts = line.split()
        try:
            at = calendar.timegm(time.strptime(parts[1][:19], "%Y-%m-%dT%H:%M:%S"))
        except (IndexError, ValueError):
            continue
        if at < since:
            continue
        out = docker_out(["top", parts[0], "-o", "pid,time"])
        if out is None:
            return None
        for row in out.splitlines()[1:]:
            cols = row.split()
            try:
                total += cpu_seconds(cols[1])
                pids.append(f"box:{cols[0]}")
            except (IndexError, ValueError):
                pass
    return total, pids


def cpu_seconds(t):
    days, _, rest = t.rpartition("-")
    total = 0.0
    for part in rest.split(":"):
        total = total * 60 + float(part)
    return total + (int(days) * 86400 if days else 0)


def slot_idle_alerts(state, now_t):
    rows = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,time=,command="], capture_output=True, text=True, timeout=20).stdout.splitlines()
    kids, cpu, cmd = {}, {}, {}
    for row in rows:
        parts = row.split(None, 3)
        if len(parts) < 3:
            continue
        kids.setdefault(parts[1], []).append(parts[0])
        try:
            cpu[parts[0]] = cpu_seconds(parts[2])
        except ValueError:
            pass
        cmd[parts[0]] = parts[3] if len(parts) > 3 else ""
    prev, cur, out = state.get("slot_idle", {}), {}, []
    # the CPU slots alone: a commit, clone, quick or model slot's run can wait at 0% CPU by design
    for slot in CPU_SLOTS:
        try:
            who, pid, taken = (open(os.path.join(OPS, f"{slot}.holder")).read().split() + [""])[:3]
        except (OSError, ValueError):
            continue
        if not os.path.isdir(os.path.join(OPS, slot)) or not alive(pid):
            continue
        tree, todo = [], list(kids.get(pid, []))
        while todo:
            c = todo.pop()
            tree.append(c)
            todo += kids.get(c, [])
        # ps reads CPU time in hundredths, so the sum is rounded to them and the same times never read as a drop
        total = round(sum(cpu.get(c, 0.0) for c in tree), 2)
        key = f"{slot}:{pid}"
        e = prev.get(key)
        if any(docker_client(cmd.get(c, "")) for c in tree):
            try:
                since = calendar.timegm(time.strptime(taken, "%Y-%m-%dT%H:%M:%SZ"))
            except ValueError:
                since = now_t
            boxes = container_cpu(since)
            if boxes is not None:
                # docker top lists live processes only, so a container that runs short processes reads flat, and a pid the last check did not see restarts the wait as a host's does
                total = round(total + boxes[0], 2)
                tree += boxes[1]
        # a total below the saved one means a step exited and took its CPU time with it, so the next step is measured from the new total
        # a pid the last check did not see started since, so its run is younger than the wait; an entry with no pids reads as this tree
        if not e or total - e["cpu"] >= SLOT_IDLE_CPU or total < e["cpu"] or set(tree) - set(e.get("pids", tree)):
            cur[key] = {"cpu": total, "pids": sorted(tree), "since": now_t, "told": False}
            continue
        e["pids"] = sorted(tree)
        cur[key] = e
        idle = SLOT_IDLE_INSTALL if any(INSTALL.search(cmd.get(c, "")) for c in tree) else SLOT_IDLE
        if now_t - e["since"] >= idle:
            top = " ".join((cmd.get(kids.get(pid, [""])[0], "") or "?").split())[:90]
            line = f"{who} holds {slot} with a run idle at 0% CPU for {ago(e['since'])} (pid {pid}: {top}); stop it if it is done, and run a server outside run-slot"
            out.append({"at": now(), "kind": "slot-idle", "line": line, "name": who, "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(e["since"]))})
            if not e["told"]:
                e["told"] = True
                notify(line, to="builder")
                log(line)
    state["slot_idle"] = cur
    return out


# A capped or ending account moves, it does not shut anything down: the owner's rule is to use a week to 100%, never to shut down at 98%.
# Once a reset per capped account, and again when its week reaches 100 after a refusal under 100, one line names every live session on it and the account with the most room, to the builder and ops;
# an account that ends within a day with room left sends ops one line per plan end, so its weeks are spent, not dropped (issue 1457).
CAPPED_SENT = os.path.join(HERE, "capped-sent.json")
ENDING_SENT = os.path.join(HERE, "ending-sent.json")
RECORD_ACCOUNT = (re.compile(r"^# account: (\S+)", re.M), re.compile(r"--account (\S+)"))


def session_account(name):
    """The account the named session runs on: the account line of its spawn.sh resume record, a login the usage gate picked included,
    else the record's --account, "glm" for a session spawn.sh pinned to
    GLM (its backends/<name>, "glm" or "claude-code glm", packages/settings' readPin), which no usage file reads, else the machine's own login: usage.json's storedLogin, else usage.json's
    account."""
    try:
        with open(os.path.join(LW, "backends", name)) as f:
            if f.read().split() in (["glm"], ["claude-code", "glm"]):
                return "glm"
    except OSError:
        pass
    try:
        with open(os.path.join(LW, "resume", f"{name}.sh")) as f:
            text = f.read()
        m = next((m for m in (r.search(text) for r in RECORD_ACCOUNT) if m), None)
    except OSError:
        m = None
    if m:
        return m.group(1)
    try:
        u = json.load(open(os.path.join(LW, "usage.json")))
        return (u.get("storedLogin") or {}).get("account") or u.get("account")
    except (OSError, ValueError, AttributeError):
        return None


def is_local(name):
    """Whether the named session runs on the machine's local model, the same ~/.playground/backends/<name> account file session_account reads for "glm":
    it is local when that file is "claude-code local", with or without the port spawn.sh's --server names after it, else the session is not (a local model cannot be told apart from a healthy compaction by time alone,
    so only it is held to a frozen token count, see the compaction branch in the pass loop)."""
    try:
        with open(os.path.join(LW, "backends", name)) as f:
            words = f.read().split()
        return re.fullmatch(r"claude-code local( [0-9]+)?", " ".join(words)) is not None
    except OSError:
        return False


def readings():
    """Each account's newest reading, from usage.json, every usage-<name>.json and usage.json's storedLogin, a week alone that takes the
    reset of its account's own file while that reset is ahead, since no running job keeps the own login's file fresh."""
    found, stored, own = {}, None, os.path.join(LW, "usage.json")
    for path in [own, *glob.glob(os.path.join(LW, "usage-*.json"))]:
        try:
            u = json.load(open(path))
            acct, written = u["account"], u["writtenAt"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if path == own and isinstance(u.get("storedLogin"), dict):
            stored = {"account": u["storedLogin"].get("account"), "rate_limits": {"seven_day": {"used_percentage": u["storedLogin"].get("week")}}, "writtenAt": written}
        if acct not in found or written > found[acct]["writtenAt"]:
            found[acct] = u
    acct = stored and stored["account"]
    if acct and (acct not in found or stored["writtenAt"] > found[acct]["writtenAt"]):
        reset = (((found.get(acct) or {}).get("rate_limits") or {}).get("seven_day") or {}).get("resets_at")
        if isinstance(reset, (int, float)) and reset > calendar.timegm(time.strptime(stored["writtenAt"], "%Y-%m-%dT%H:%M:%SZ")):
            stored["rate_limits"]["seven_day"]["resets_at"] = reset
        found[acct] = stored
    return found


def capped_alert(names, limited=None):
    """One line per capped account a named live session runs on, to the builder and ops once a reset, and again when its week reaches 100 after a refusal under 100, naming every session on the account
    and the account with the most room, since the owner's rule is to use a week to 100%, not to shut anything down: ops-session-resume's account
    move moves them (playbook's LIFECYCLE.md). limited holds the accounts the usage limit holds live; its key is the reset to the hour,
    which falls on the hour, since usage.json's resets_at wobbles by a second (1793026800 and 1793026799 sent the line twice), or the ISO
    week for a reading with no reset."""
    weeks = {}
    for acct, u in readings().items():
        try:
            w = u["rate_limits"]["seven_day"]
            weeks[acct] = (float(w["used_percentage"]), w.get("resets_at"))
        except (KeyError, TypeError, ValueError):
            continue
    try:
        sent = json.load(open(CAPPED_SENT)).get("keys") or {}
    except (OSError, ValueError, AttributeError):
        sent = {}
    limited = limited or set()
    by_acct = {}
    for name in names:
        by_acct.setdefault(session_account(name), []).append(name)
    alerts = []
    for acct in sorted(a for a in by_acct if a in weeks and (weeks[a][0] >= 100 or a in limited)):
        pct, reset = weeks[acct]
        timed = isinstance(reset, (int, float))
        key = round(reset / 3600) if timed else time.strftime("%G-W%V", time.gmtime())
        when = time.strftime("%a %d %b %H:%MZ", time.gmtime(reset)) if timed else "unknown"
        target = most_room(acct)
        move = f"Most room: {target[0]} (week {target[1]:g}%)" if target else "No account in usage.json's accounts has room"
        # limited holds a session limit's refusal too, so a week under 100 names neither a week nor its reset
        held = f"{acct}'s week is at {pct:.0f}% (resets {when})" if pct >= 100 else f"{acct}: a session hit a usage limit"
        line = f"CAP 100%: {held}; on it: {', '.join(sorted(by_acct[acct]))}. {move}; {'ops-session-resume moves them to the account with room on its own' if target else 'each waits for its reset'}."
        # a refusal under 100 is marked apart, so the week reaching 100 still sends its line, and a later refusal sends none
        mark = key if pct >= 100 else f"{key} refused"
        if sent.get(acct) not in (key, mark):
            for to in ("builder", "ops"):
                notify(line, to=to)
            sent[acct] = mark
            with open(CAPPED_SENT + ".tmp", "w") as f:
                json.dump({"at": now(), "keys": sent}, f)
            os.replace(CAPPED_SENT + ".tmp", CAPPED_SENT)
            log(line)
        alerts.append({"at": now(), "kind": "capped", "line": line, "name": acct, "since": now()})
    return alerts


def ending_alert():
    """One line per plan end to ops for each Claude account that ends within a day with its week under 100, naming the account, its end and
    the points left, so the weeks the factory paid for are spent, not dropped; its sent key is the row's ends value, so a new end sends
    again (issue 1457)."""
    rows = setting("usage.accounts")
    if not isinstance(rows, list):
        return []
    weeks = {}
    for acct, u in readings().items():
        try:
            weeks[acct] = float(u["rate_limits"]["seven_day"]["used_percentage"])
        except (KeyError, TypeError, ValueError):
            continue
    try:
        sent = json.load(open(ENDING_SENT)).get("keys") or {}
    except (OSError, ValueError, AttributeError):
        sent = {}
    alerts = []
    for row in rows:
        if not isinstance(row, dict) or row.get("provider", "claude") != "claude":
            continue
        acct, ends = row.get("email"), row.get("ends")
        if not (isinstance(acct, str) and isinstance(ends, str)):
            continue
        try:
            t = datetime.datetime.fromisoformat(ends).timestamp()
        except ValueError:
            continue
        pct = weeks.get(acct)
        if t - time.time() >= 86_400 or pct is None or pct >= 100:
            continue
        key = ends
        line = f"ENDING: {acct}'s plan ends {time.strftime('%a %d %b %H:%MZ', time.gmtime(t))} with {100 - pct:g} points left; spend them (a week's use does not carry over)."
        if sent.get(acct) != key:
            notify(line, to="ops")
            sent[acct] = key
            with open(ENDING_SENT + ".tmp", "w") as f:
                json.dump({"at": now(), "keys": sent}, f)
            os.replace(ENDING_SENT + ".tmp", ENDING_SENT)
            log(line)
        alerts.append({"at": now(), "kind": "ending", "line": line, "name": acct, "since": now()})
    return alerts


def cycle(state):
    live = herdr_sessions()
    blocks, compacting, now_t, cleared = {}, {}, time.time(), []
    mover = moving(now_t)
    kinds = roster_kinds()
    skipped, api_found = 0, {}
    for s in live:
        name = name_of(s)
        role = kind_of(name, kinds)
        try:
            if quiet_for(s.get("transcript_path") or "", now_t) < QUIET_READ:
                skipped += 1
                continue  # wrote a work line in the last minute: at work, so its screen is not read (read budget)
        except OSError:
            pass
        if (role in FACTORY_KINDS or is_lead(name, kinds) or "dispatcher" in (role, manager_kind_of_name(name), named_kind(name))) and role != "probe":
            stop = api_error_stop(s, now_t)
            if stop is not None:
                api_found[s["session_id"]] = (name, stop)
        try:
            lines = screen(s)
        except Exception as e:
            if s["surface_id"] not in state.setdefault("unreadable", {}):
                log(f"{name}: read-screen failed: {e}")
            state["unreadable"][s["surface_id"]] = name
            continue
        state.setdefault("unreadable", {}).pop(s["surface_id"], None)
        kind, line, stuck, comp = read_block(lines, s)
        if comp is not None:
            # tracked apart from blocks, since state.json lists every block as Stuck and most compactions are healthy; it joins blocks only once alertable
            comp_line, count, stopped = comp
            prev = state.get("compacting", {}).get(s["surface_id"], {})
            is_loc = is_local(name)
            track = {
                "alerted": prev.get("alerted", 0),
                "count": count,
                "countSince": prev.get("countSince", now_t) if count == prev.get("count") else now_t,
                "since": prev.get("since", now_t),
            }
            compacting[s["surface_id"]] = track
            # a stop above the line alerts at first sight; else a local session's ↓ count unmoved for 10 minutes, or a non-local one compacting 10 minutes; each re-alerted every REALERT
            frozen = is_loc and count is not None and count == prev.get("count")
            hold = (now_t - track["countSince"] >= 600) if frozen else (not is_loc and now_t - track["since"] >= 600)
            if not (stopped or hold):
                continue
            if stopped:
                detail = f"a stop sits above the line, compacting for {ago(track['since'])}: {comp_line}"
            elif frozen:
                detail = f"stuck past 10 minutes: {comp_line} (the spinner's ↓ count is frozen at {count} for {ago(track['countSince'])})"
            else:
                detail = f"stuck past 10 minutes: {comp_line} (compacting for {ago(track['since'])})"
            blocks[f"{s['surface_id']}:compacting"] = {"kind": "compacting", "line": detail, "name": name, "since": track["since"], "alerted": track["alerted"],
                                                       "surface": s["surface_id"], "workspace": s["workspace_id"]}
            if now_t - track["alerted"] >= REALERT and not hook_owned(s["session_id"]):
                track["alerted"] = now_t
                notify(f"{name} is compacting, {detail}", to=alert_to(name, s.get("transcript_path")))
                log(f"{name} is compacting, {detail}")
            continue
        if not kind:
            if stuck:
                key = f"{s['surface_id']}:usage-limit-stuck"
                prev = state["blocks"].get(key, {})
                blocks[key] = {"account": session_account(name), "kind": "usage-limit-stuck", "line": f"{stuck[0]} (still showing {int(stuck[1] // 60)}m after that reset; nudge it)", "name": name,
                               "since": prev.get("since", now_t), "alerted": prev.get("alerted", 0), "surface": s["surface_id"], "workspace": s["workspace_id"]}
                if not blocks[key]["alerted"] and not held_for_move("usage-limit-stuck", mover):
                    blocks[key]["alerted"] = now_t
                    notify(f"{name} is blocked on a usage-limit-stuck prompt: {blocks[key]['line']}", to=alert_to(name, s.get("transcript_path")))
            continue
        key = f"{s['surface_id']}:{kind}"
        prev = state["blocks"].get(key, {})
        since = prev.get("since", now_t)
        if kind == "usage-limit" and LIMIT_DIALOG.search("\n".join(lines[-15:])):
            has_room, why = dialog_room(name, lines)
            if has_room:
                sent, answer = escape(s, name, "the usage-limit dialog")
                time.sleep(5 if sent else 0)
                after = screen(s) if sent else None
                still, _ = blocked(after) if sent else ("usage-limit", None)
                inline = limit_line(after) if still != "usage-limit" else None
                if inline and inline[1] <= 120:
                    still, line = "usage-limit", f"{inline[0]} (Escape cleared the dialog; the limit still holds)"
                if still != "usage-limit":
                    log(f"{name}: cleared the usage-limit dialog with Escape ({why})")
                    cleared.append(name)
                    continue
                elif not inline:
                    log(f"{name}: Escape did not clear the usage-limit dialog")
                    line = f"{line} (Escape did not clear it)"
                else:
                    log(f"{name}: Escape cleared the usage-limit dialog, but its limit line still shows before its reset; kept as a usage-limit block")
            else:
                line = f"{line} (no room: {why})"
        blocks[key] = {"kind": kind, "line": line, "name": name, "since": since, "alerted": prev.get("alerted", 0), "surface": s["surface_id"], "workspace": s["workspace_id"]}
        if kind in LIMIT_KINDS:
            blocks[key]["account"] = session_account(name)  # capped_alert reads it as an account the limit holds live
        due = not blocks[key]["alerted"] if kind in LIMIT_KINDS else now_t - blocks[key]["alerted"] >= REALERT
        if due and not held_for_move(kind, mover) and not (kind != "usage-limit" and hook_owned(s["session_id"])):
            blocks[key]["alerted"] = now_t
            msg = f"{name} is blocked on a {kind} prompt, waiting {ago(since)}: {line}"
            if kind == "permission":
                msg = f"{msg} {prompt_answer(name, s['session_id'], lines)}".rstrip()
            if kind == "usage-limit":
                limit_alert(name, line, s.get("transcript_path"))
            else:
                notify(msg, to=alert_to(name, s.get("transcript_path")))
            log(msg)
    state["blocks"] = blocks
    state["compacting"] = compacting
    # a limit block's own alert went once; while any alerted one holds, the builder and dispatcher get one summary an hour (a move's dispatcher gets its own, below)
    if mover or not any(b["kind"] in LIMIT_KINDS and b["alerted"] for b in blocks.values()):
        state.pop("limitSummaryAt", None)
    elif now_t - state.setdefault("limitSummaryAt", now_t) >= LIMIT_SUMMARY:
        state["limitSummaryAt"] = now_t
        summary = move_summary(blocks)
        for to in ("builder", "dispatcher"):
            notify(summary, to=to)
        log(f"limit summary: {summary}")
    # during a move each session's limit alert waits, and the move's dispatcher gets one summary every REALERT instead; the alerts come back once move.json ends
    if not mover:
        state.pop("moveAlerted", None)
    elif any(b["kind"] in LIMIT_KINDS for b in blocks.values()) and now_t - state.get("moveAlerted", 0) >= REALERT:
        state["moveAlerted"] = now_t
        summary = move_summary(blocks)
        notify(summary, to=mover)
        log(f"move summary to {mover}: {summary}")
    st = stall(live, state)
    with open(os.path.join(HERE, "state.json.tmp"), "w") as f:
        json.dump({"blocked": sorted(({k: v for k, v in b.items() if k != "alerted"} | {"since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(b["since"]))} for b in blocks.values()), key=lambda b: b["since"]), "sessions": len(live), "unreadable": sorted(state.get("unreadable", {}).values()), "writtenAt": now()}, f, indent=1)
    os.replace(os.path.join(HERE, "state.json.tmp"), os.path.join(HERE, "state.json"))
    # what dispatcher and the Builder must see with no relay: every live block
    alerts = [{"at": now(), "kind": b["kind"], "line": b["line"], "name": b["name"], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(b["since"]))} for b in blocks.values()]
    if st:
        alerts.append({"at": now(), "kind": "stall", "line": st, "name": "merge queue", "since": now()})
    try:
        alerts += capped_alert(
            [name_of(s) for s in live],
            limited={b.get("account") for b in blocks.values() if b["kind"] == "usage-limit"} - {None},
        )
    except Exception as e:
        log(f"capped account check failed: {type(e).__name__}: {e}")
    try:
        alerts += ending_alert()
    except Exception as e:
        log(f"ending account check failed: {type(e).__name__}: {e}")
    state["login_stops"] = [sid for sid in state.get("login_stops", []) if sid in {s["session_id"] for s in live}]
    try:
        alerts += api_stop_alerts(state, api_found, now_t)
    except Exception as e:
        log(f"api-error stop check failed: {type(e).__name__}: {e}")
    try:
        alerts += slot_idle_alerts(state, now_t)
    except Exception as e:
        log(f"slot-idle check failed: {type(e).__name__}: {e}")
    alerts += docker_check(state)
    try:
        alerts += memory_files()
    except Exception as e:
        log(f"memory check failed: {type(e).__name__}: {e}")
    try:
        jobs = heavy_jobs()
        alerts += slot_alerts(jobs, heavy_cap(), now())
        state["heavy"] = len(jobs)
    except Exception as e:
        log(f"heavy-jobs check failed: {type(e).__name__}: {e}")
    try:
        stuck = slot_stuck(state, now_t)
        if stuck:
            alerts.append(stuck)
            # one send per line kind in an episode, the no-fit and could-take lines each once, a kind change sending again; a hold's line is listed alone, since the hold stands on purpose (issue 1842)
            told = state["slot_free"].setdefault("told_cases", [])
            if stuck["case"] != "hold" and stuck["case"] not in told:
                told.append(stuck["case"])
                notify(stuck["line"], to="builder")
    except Exception as e:
        log(f"slot-stuck check failed: {type(e).__name__}: {e}")
    # ops-sweep's PR stalls (idle 30 minutes or 4 verdicts at one sub-5 score, not held), while its file is fresh (written within 15 minutes)
    try:
        u = json.load(open(os.path.join(OPS, "alerts-usage.json")))
        if now_t - calendar.timegm(time.strptime(u["writtenAt"], "%Y-%m-%dT%H:%M:%SZ")) < 900:
            alerts += u.get("alerts", [])
    except (OSError, ValueError, KeyError):
        pass
    try:
        prs = json.load(open(os.path.join(OPS, "alerts-prs.json")))
        if now_t - calendar.timegm(time.strptime(prs["writtenAt"], "%Y-%m-%dT%H:%M:%SZ")) < 900:
            alerts += [a | {"since": a["lastActivityAt"]} for a in prs.get("alerts", [])]
    except (OSError, ValueError, KeyError):
        pass
    with open(os.path.join(OPS, "alerts-pending.json.tmp"), "w") as f:
        json.dump({"alerts": sorted(alerts, key=lambda a: a["since"]), "writtenAt": now()}, f, indent=1)
    os.replace(os.path.join(OPS, "alerts-pending.json.tmp"), os.path.join(OPS, "alerts-pending.json"))
    parts = [f"{len(live)} sessions", f"{len(blocks)} blocked", f"{state.get('heavy', '?')} heavy jobs"] + ([f"cleared {', '.join(cleared)}"] if cleared else []) + ([st] if st else [])
    return ", ".join(parts), blocks


def dashboard_db():
    """The live dashboard's /api/health `db` reading ("ok", "unreachable"), or None when it cannot be read: the checkout on live.branch, its API by portless as ops-dashboard's supervisor reads it, in the folder portlessDir() names, whose CA curl trusts (on Linux the 1355 proxy's TLS marker and CA sit in ~/.portless/fallback)."""
    try:
        setting = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), "packages", "scripts", "src", "playground", "setting.ts")
        live = subprocess.run(["bun", setting, "--text", "live.branch"], capture_output=True, text=True, timeout=30).stdout.strip()
        tree = subprocess.run(["git", "-C", CHECKOUT, "worktree", "list", "--porcelain"], capture_output=True, text=True, timeout=10).stdout
        dashboard = next((b.split("\n")[0].removeprefix("worktree ") for b in tree.split("\n\n") if live and f"branch refs/heads/{live}" in b.split("\n")), None)
        if not dashboard:
            return None
        pdir = subprocess.run(["bun", "--no-env-file", "-e", "console.log((await import('./api/hono/src/lib/dev/proxy.ts')).portlessDir())"], cwd=dashboard, capture_output=True, text=True, timeout=20).stdout.strip()
        env = {**os.environ, "PORTLESS_STATE_DIR": pdir} if pdir else None
        api = subprocess.run(["bunx", "portless", "get", "api.playground"], cwd=dashboard, env=env, capture_output=True, text=True, timeout=20).stdout.strip()
        if not api.startswith("http"):
            return None
        ca = os.path.join(pdir, "ca.pem") if pdir else ""
        trust = ["--cacert", ca] if ca and os.path.isfile(ca) else []
        body = subprocess.run(["curl", "-s", "-m", "5", *trust, f"{api}/api/health"], capture_output=True, text=True, timeout=10).stdout
        return json.loads(body)["data"]["db"]
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
        return None


def docker_check(state, timeout=20):
    """The Docker engine (OrbStack) hung twice on 9 Oct (00:51Z, 01:43Z) with nothing logged: probe it each cycle, log the answer, alert after two misses.
    A probe that times out while the live dashboard's db reads unreachable is a live-dashboard outage, so OrbStack restarts at once, once per outage."""
    t0 = time.time()
    hung = False
    try:
        ok = subprocess.run(["docker", "info", "--format", "{{.ServerVersion}}"], capture_output=True, timeout=timeout).returncode == 0
    except subprocess.TimeoutExpired:
        ok, hung = False, True
    took = time.time() - t0
    with open(os.path.join(HERE, "docker-health.log"), "a") as f:
        f.write(f"{now()} {'ok' if ok else 'HUNG'} {took:.1f}s\n")
    state["docker_misses"] = 0 if ok else state.get("docker_misses", 0) + 1
    # a file, so a restart's 3 minutes past ops-up's stale bound, which restarts this job, still counts as this outage's one restart
    mark = os.path.join(HERE, "orb-restarted")
    if ok and os.path.exists(mark):
        os.remove(mark)
    if hung and not os.path.exists(mark) and dashboard_db() == "unreachable":
        with open(mark, "w") as f:
            f.write(now() + "\n")
        codes = []
        for verb, limit in (("stop", 60), ("start", 120)):
            try:
                codes.append(subprocess.run(["orbctl", verb], capture_output=True, timeout=limit).returncode)
            except (OSError, subprocess.TimeoutExpired) as e:
                codes.append(type(e).__name__)
        line = f"docker info hung while the live dashboard's db read unreachable, so ops-unstick restarted OrbStack: orbctl stop exited {codes[0]}, orbctl start exited {codes[1]}"
        log(line)
        notify(line, to="ops")
        return [{"at": now(), "kind": "docker-restarted", "line": line, "name": "machine", "since": now()}]
    if state["docker_misses"] >= 2:
        return [{"at": now(), "kind": "docker-hung", "line": f"docker info has not answered for {state['docker_misses']} cycles; restart OrbStack (orbctl stop, orbctl start)", "name": "machine", "since": now()}]
    return []


# builder, 12 Oct: a waiter on a pre-edit copy of run-slot.sh held the queue's head while run-slot sat free; flag it after 2 minutes, but
# only while run-slot.sh's can-take, asked for the head's own ticket and so its own units (issue 1216), says that waiter could take run-slot now, since under the load units a waiter for units that are not
# free waits beside a free run-slot by design (a review's round 1)
def slot_stuck(state, now_t):
    env = os.environ | {"RUN_SLOT_OPS": OPS}
    head = subprocess.run(["bash", os.path.join(CODE, "run-slot.sh"), "head"], env=env, capture_output=True, text=True, timeout=30).stdout.strip()
    first = head.split("-", 2) if head.count("-") >= 2 else None
    held = os.path.isdir(os.path.join(OPS, "run-slot"))
    sf = state.get("slot_free") or {}
    if not first or held or taken_since(sf.get("since", now_t)):
        state["slot_free"] = None
        return None
    if sf.get("ticket") != first[0] + first[1]:
        state["slot_free"] = {"ticket": first[0] + first[1], "since": now_t}
        return None
    if now_t - sf["since"] < 120:
        return None
    can = subprocess.run(["bash", os.path.join(CODE, "run-slot.sh"), "can-take", "run-slot", head], env=env, capture_output=True, text=True, timeout=30)
    # issue 1842: a standing focus hold closes can-take on purpose, so the line names that hold, not a stall
    hold = re.search(r"^run-slot\.sh: held by run-slot\.focus for (\S+)$", can.stderr, re.M)
    if can.returncode != 0 and hold:
        line = f"run-slot free for {int(now_t - sf['since'])}s while {first[2]} (pid {first[1]}) heads the queue, held by {hold.group(1)}'s focus (run-slot.focus), a hold, not a stall"
        return {"at": now(), "kind": "slot-stuck", "case": "hold", "line": line, "name": first[2], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sf["since"]))}
    # PG-3482: the big-set rule closes can-take on purpose too, so the line names that hold
    big = re.search(r"^run-slot\.sh: held by the big-set rule: (.+)$", can.stderr, re.M)
    if can.returncode != 0 and big:
        line = f"run-slot free for {int(now_t - sf['since'])}s while {first[2]} (pid {first[1]}) heads the queue, held by the big-set rule ({big.group(1)}), a hold, not a stall"
        return {"at": now(), "kind": "slot-stuck", "case": "hold", "line": line, "name": first[2], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sf["since"]))}
    # PG-3621: the Playground cap closes can-take on purpose too, so the line names that hold
    cap = re.search(r"^run-slot\.sh: held by the Playground cap: (.+)$", can.stderr, re.M)
    if can.returncode != 0 and cap:
        line = f"run-slot free for {int(now_t - sf['since'])}s while {first[2]} (pid {first[1]}) heads the queue, held by the Playground cap ({cap.group(1)}), a hold, not a stall"
        return {"at": now(), "kind": "slot-stuck", "case": "hold", "line": line, "name": first[2], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sf["since"]))}
    # PG-3675: the hard stop closes can-take on purpose too, so the line names that hold
    hard = re.search(r"^run-slot\.sh: held by the hard stop: (.+)$", can.stderr, re.M)
    if can.returncode != 0 and hard:
        line = f"run-slot free for {int(now_t - sf['since'])}s while {first[2]} (pid {first[1]}) heads the queue, held by the hard stop ({hard.group(1)}), a hold, not a stall"
        return {"at": now(), "kind": "slot-stuck", "case": "hold", "line": line, "name": first[2], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sf["since"]))}
    if can.returncode != 0:
        # issue 1416: the units rule beside a free slot is as designed, so the alert only names it: the slot, the head's units, each holder's
        try:
            t = open(os.path.join(OPS, "run-slot.waiters", head)).read().split()
            units = t[2] if len(t) > 2 and t[2] in ("1", "2", "3") else ""
        except OSError:
            units = ""
        holds = []
        for f in sorted(os.listdir(OPS)):
            if not (f.startswith("run-slot") and f.endswith(".holder")):
                continue
            if not os.path.isdir(os.path.join(OPS, f[: -len(".holder")])):
                continue
            try:
                u = open(os.path.join(OPS, f)).read().split(" ", 4)[3].strip()
            except (OSError, IndexError, ValueError):
                continue
            if u in ("1", "2", "3"):
                holds.append(f"{f[: -len('.holder')]} holds {u} unit{'s' if u != '1' else ''}")
        line = (
            f"run-slot free for {int(now_t - sf['since'])}s while {first[2]} (pid {first[1]}) heads the queue, "
            + (f"its {units} units fit no open slot" if units else "its units fit no open slot")
            + (f", {', '.join(holds)}" if holds else ", no units held")
        )
        return {"at": now(), "kind": "slot-stuck", "case": "no-fit", "line": line, "name": first[2], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sf["since"]))}
    line = f"run-slot free for {int(now_t - sf['since'])}s while {first[2]} (pid {first[1]}) heads the queue, could take it and takes nothing"
    return {"at": now(), "kind": "slot-stuck", "case": "could-take", "line": line, "name": first[2], "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sf["since"]))}


# whether run-slot.runs.log shows run-slot taken at or after since, a sample of the window that found it held between this job's own reads, 2 minutes apart
def taken_since(since):
    try:
        with open(os.path.join(OPS, "run-slot.runs.log"), "rb") as f:
            f.seek(max(0, os.fstat(f.fileno()).st_size - 200_000))
            lines = f.read().decode(errors="replace").splitlines()
    except OSError:
        return False
    at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(since))
    return any(len(p) > 4 and p[1] == "start" and p[4] == "run-slot" and p[0] >= at for p in (l.split(" ") for l in lines))


def main():
    os.makedirs(HERE, exist_ok=True)
    lock = open(os.path.join(HERE, "run.lock"), "w")
    if not ONCE:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            sys.exit("ops-unstick is already running")
    state = {"blocks": {}}
    try:
        prev = json.load(open(os.path.join(HERE, "state.json")))
        for b in prev.get("blocked", []):
            state["blocks"][f"{b['surface']}:{b['kind']}"] = b | {"since": calendar.timegm(time.strptime(b["since"], "%Y-%m-%dT%H:%M:%SZ")), "alerted": time.time()}
    except (OSError, ValueError, KeyError):
        pass
    while True:
        try:
            detail, blocks = cycle(state)
            result = "ok"
        except Exception as e:
            detail, result = "", f"error: {type(e).__name__}: {e}"[:120]
        if ONCE:
            print(result, detail)
            for b in blocks.values() if result == "ok" else []:
                print(f"  {b['name']}: {b['kind']} since {ago(b['since'])}: {b['line']}")
            return
        beat("ops-unstick", os.getpid(), STARTED, CYCLE, result, {"detail": detail[:120]})
        time.sleep(CYCLE)


if __name__ == "__main__":
    main()
