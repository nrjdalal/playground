#!/bin/bash
# The benchmark's "before": run-slot.sh's gauges refresh, its three macOS readings as gauges() takes them
if [ "$(uname)" = Darwin ]; then
  idle=$(top -l 2 -n 0 2>/dev/null | sed -nE 's/^CPU usage:.* ([0-9.]+)% idle.*/\1/p' | awk 'END { if (NR == 2) print }')
  swap=$(vm_stat -c 2 1 2>/dev/null | awk '!c { for (i = 1; i <= NF; i++) if ($i == "swapins") c = i; next } { n++; v = $c } END { if (n == 2 && v ~ /^[0-9]+$/) print v }')
  read -r tps mbs <<< "$(iostat -d -c 2 -w 1 disk0 2>/dev/null | awk 'NF == 3 && $2 ~ /^[0-9]+$/ { n++; t = $2; m = $3 } END { if (n == 2) print t, m }')"
  echo "$idle $swap $tps $mbs"
fi
