#!/usr/bin/env bash
# run-whole.sh <session name> <script.ts> [args]: runs a script from the session's own scratch or scratchpad folder as a systemd user unit, so every server and browser it started ends with it, after a crash or a kill too. The end of this caller ends its own unit alone.
set -u
die() { echo "run-whole.sh: $1" >&2; exit 1; }
command -v systemd-run > /dev/null || die "this machine has no systemd, so nothing would end what the script leaves; it was not run"
name=${1-} data=$(realpath -- "${PLAYGROUND_DATA_DIR:-$HOME/.playground}") script=$(realpath -e -- "${2-}" 2> /dev/null)
# the session's own name, where its launch gives one
mine=$(bun --no-env-file -e 'const { registryName } = await import(process.argv[1]); console.log((await registryName(process.env.CLAUDE_CODE_SESSION_ID ?? "")) ?? "")' "$(dirname -- "$(realpath -- "$0")")/hooks/role.ts") || die "could not read this session's name"
[[ -z $mine || $mine == "$name" ]] || die "this session is $mine, not $name"
[[ -f $script && $script =~ ^"$data"/scratch(pad)?/"$name"/.*\.ts$ ]] ||
  die "usage: run-whole.sh <session name> <script.ts> [args], the script a file in $data/scratchpad/<session name>/ or $data/scratch/<session name>/"
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
# each variable by its name alone, so no value is on a command line
vars=()
while read -r var; do [[ $var =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && vars+=("--setenv=$var"); done < <(compgen -e)
# in the unit, tail waits for this caller, so its end by any signal, a SIGKILL too, ends the unit; bash stays the main process, so a killed script reads 137 as in a direct run; the desktop bus is off, since Chrome moves itself out of the unit through it
exec systemd-run --user --wait --pipe --quiet --collect --same-dir --expand-environment=no -p MemoryMax=12G -p TimeoutStopSec=5 \
  "${vars[@]}" --unit="$name-$$-$(date +%s)" -- bash -c '(tail --pid="$0" -f /dev/null; kill $$) & DBUS_SESSION_BUS_ADDRESS=disabled: bun "$@"; exit' "$$" "$script" "${@:3}"
