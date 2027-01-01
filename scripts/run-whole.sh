#!/usr/bin/env bash
# run-whole.sh <session name> <script.ts> [args]: runs a script from the session's own scratch or scratchpad folder as a systemd user unit, so every server and browser it started ends with it, after a crash or a kill too. The end of this caller, or of its Claude session, ends its own unit alone.
set -u
die() { echo "run-whole.sh: $1" >&2; exit 1; }
command -v systemd-run > /dev/null || die "this machine has no systemd, so nothing would end what the script leaves; it was not run"
# the caller's variables, by name alone, so no value is on a command line; this file's own start with rw_, so none of the caller's is written over
mapfile -t rw_vars < <(compgen -e)
rw_name=${1-} rw_data=$(realpath -- "${PLAYGROUND_DATA_DIR:-$HOME/.playground}") rw_script=$(realpath -e -- "${2-}" 2> /dev/null)
# the session's own name, where its launch gives one
rw_mine=$(bun --no-env-file -e 'const { registryName } = await import(process.argv[1]); console.log((await registryName(process.env.CLAUDE_CODE_SESSION_ID ?? "")) ?? "")' "$(dirname -- "$(realpath -- "$0")")/hooks/role.ts") || die "could not read this session's name"
[[ -z $rw_mine || $rw_mine == "$rw_name" ]] || die "this session is $rw_mine, not $rw_name"
[[ -f $rw_script && $rw_script =~ ^"$rw_data"/scratch(pad)?/"$rw_name"/.*\.ts$ ]] ||
  die "usage: run-whole.sh <session name> <script.ts> [args], the script a file in $rw_data/scratchpad/<session name>/ or $rw_data/scratch/<session name>/"
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
# in the unit, each tail waits for one process, this caller or its Claude session, so the end of either by any signal, a SIGKILL too, ends the script, which has 5 seconds to clean up
# bash stays the main process and waits for the script, so a killed one reads 137 as in a direct run; at its end KillMode=mixed kills what is left at once, since a server that outlived a SIGTERM would turn exit code 0 into 1
# every variable the caller does not have goes, since systemd adds the desktop's and its own; the desktop bus is off, since Chrome moves itself out of the unit through it
exec systemd-run --user --wait --pipe --quiet --collect --same-dir --expand-environment=no \
  -p MemoryMax=12G -p MemorySwapMax=0 -p Nice="$(nice)" -p KillMode=mixed -p TimeoutStopSec=5 \
  "${rw_vars[@]/#/--setenv=}" --unit="$rw_name-$$-$(date +%s)" -- bash -c '
    trap : TERM
    for rw_pid in "$0" ${CLAUDE_PID-}; do (trap "" TERM; tail --pid="$rw_pid" -f /dev/null; kill -- -$$; sleep 5; kill -KILL $$) & done
    for rw_var in $(compgen -e); do [[ $1 == *" $rw_var "* ]] || unset "$rw_var"; done
    DBUS_SESSION_BUS_ADDRESS=disabled: bun "${@:2}"; exit' "$$" " ${rw_vars[*]} " "$rw_script" "${@:3}"
