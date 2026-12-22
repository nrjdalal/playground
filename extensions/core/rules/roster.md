`~/.playground/roster.json` changes only through `scripts/roster.ts`, on every start, dispatch, report, merge and end.
One writer keeps the roster whole for every reader, the Dashboard, the hooks and the managers.
The `no-roster-write` hook refuses a factory session's Edit, Write or shell write to it, naming `scripts/roster.ts` as its one writer.
Each write keeps the five versions before it beside the roster, `roster.json.1` (the newest) to `roster.json.5`, mode 600: a lost row comes back from the newest one that holds it, through `roster.ts set`.
`PLAYGROUND_DATA_DIR` is the one variable of its own that moves the roster's file, passed on the command itself (`env PLAYGROUND_DATA_DIR=<scratch> bun scripts/roster.ts ...`).
A write holds the lock from its read to its write, so two writes at once both land; a held lock is waited on for 15 s, then the write refuses with exit 1, naming the lock's holder, and writes nothing, so run it again.
The system holds that lock on `roster.json.lock.db`, an empty file that stays, and frees it when the write's process ends; a write also holds `roster.json.lock`, the one an older copy of the script knows, and takes it over when its process is gone or it is over 30 s old.
Done when the roster's entry for each session you started, dispatched or ended reads its state now.
What to write, and when, is in playbook's ROSTER.md.
