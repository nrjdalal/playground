import { type Group } from "./_shared"

// #3622: a program script runs after its file or in its -c text, and one GNU parallel runs from its template or its input; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-kill-by-name"],
    rows: () => [
      ["a kill by name script runs after its file", "script -q /dev/null pkill node"],
      ["a kill by name script runs after its file and a --", "script -q /dev/null -- pkill node"],
      ["a kill by name in script's -c text", "script -c 'pkill node'"],
      ["a kill by name in script's -c text in a cluster", "script -qc 'pkill node' /dev/null"],
      [
        "a kill by name in script's long command option attached",
        "script --command='pkill node' /dev/null",
      ],
      ["a kill by name parallel's template runs", "parallel pkill ::: node"],
      [
        "a kill by name in parallel's template with a replacement string",
        "parallel 'pkill {}' ::: node",
      ],
      ["a kill by name parallel runs after a jobs option", "parallel -j 2 pkill ::: node"],
      ["a kill by name in script's -c text after its file", "script /dev/null -c 'pkill node'"],
      [
        "a kill by name in script's -c text after a flag and its file",
        "script -q /dev/null -c 'pkill node'",
      ],
      [
        "a kill by name in script's second -c text, the one that wins",
        "script -c true -c 'pkill node' /dev/null",
      ],
      [
        "a kill by name in script's long command option after a -c",
        "script -qc true --command 'pkill node' /dev/null",
      ],
      [
        "a kill by name in a --command prefix with its text attached",
        "script --comm='pkill node' /dev/null",
      ],
      [
        "a kill by name in a --command prefix with its text apart",
        "script --com 'pkill node' /dev/null",
      ],
      ["a kill by name in a short --command prefix and no file", "script --co='pkill node'"],
      [
        "a kill by name parallel -q runs as its own words",
        "parallel -q env \"X='\" sh -c 'pkill node' \"{}'\" ::: a",
      ],
      [
        "a kill by name parallel --quote runs as its own words",
        "parallel --quote env \"X='\" sh -c 'pkill node' \"{}'\" ::: a",
      ],
      ["a kill by name in a word after moreutils' leading --", "parallel -- true 'pkill node'"],
      [
        "a kill by name in a word after moreutils' -- past an option",
        "parallel -j2 -- true 'pkill node'",
      ],
      ["a kill by name sem runs", "sem pkill node"],
      ["a kill by name in sem's template after a jobs option", "sem -j 2 'pkill node'"],
      ["a kill by name env_parallel's template runs", "env_parallel pkill ::: node"],
      [
        "a kill by name in script's -c past a -- that is -B's value",
        "script /dev/null -B -- -c 'pkill node'",
      ],
      [
        "a kill by name in script's -c past a -- that is -E's value",
        "script /dev/null -E -- -c 'pkill node'",
      ],
      [
        "a kill by name in script's -c past a -- that is --log-in's value",
        "script /dev/null --log-in -- -c 'pkill node'",
      ],
      [
        "a kill by name in script's -c past a -- that ends a flag cluster's value",
        "script /dev/null -qB -- -c 'pkill node'",
      ],
      [
        "a kill by name in script's last -c past a -- that is the first -c's text",
        "script -c -- -c 'pkill node' /dev/null",
      ],
      ["a kill by name piped into parallel --wait", "echo 'pkill node' | parallel --wait"],
    ],
  },
  {
    folders: ["checkout"],
    guards: ["no-hidden-program"],
    rows: () => [
      ["a program in a variable script runs", 'script -q /dev/null "$X"'],
      ["a program in a variable parallel runs", 'parallel "$X" ::: a'],
      ["a program parallel takes from its inputs", "parallel ::: 'pkill node'"],
      ["a program parallel puts in place of its replacement string", "parallel {} ::: pkill"],
      ["a program in place of -I's string in a cluster", "parallel -kI X X node ::: pkill"],
      ["a program in place of -I's string attached in a cluster", "parallel -kIX X node ::: pkill"],
      [
        "a program in place of a --replace prefix's string attached",
        "parallel --repl=X X node ::: pkill",
      ],
      [
        "a program in place of a --replace prefix's string apart",
        "parallel --repla X X node ::: pkill",
      ],
      [
        "a program parallel reruns from its joblog",
        "parallel --retry-failed --joblog log true ::: a",
      ],
      ["a program an -S sshlogin names", "parallel -S 'sh x' true ::: a"],
      ["a program a --sshlogin names", "parallel --sshlogin 'sh x' true ::: a"],
      ["a program a file of sshlogins may name", "parallel --slf f true ::: a"],
      ["options -J reads from a profile", "parallel -J prof true ::: a"],
      ["options --profile reads from a profile", "parallel --profile prof true ::: a"],
      ["options the PARALLEL variable hands parallel", "PARALLEL='--ssh x' parallel true ::: a"],
      [
        "options a PARALLEL exported earlier on the line hands parallel",
        "export PARALLEL='--rpl x'; parallel true ::: a",
      ],
      [
        "options a PARALLEL set and then exported earlier on the line hands parallel",
        "PARALLEL='--rpl x'; export PARALLEL; parallel true ::: a",
      ],
      ["options a PARALLEL set earlier on the line hands sem", "PARALLEL=x; sem true"],
      ["a program parallel --wait runs from its source", "parallel --wait ::: 'pkill node'"],
      ["a program piped into env_parallel --wait", "echo 'pkill node' | env_parallel --wait"],
    ],
  },
  {
    folders: ["checkout"],
    guards: ["no-desktop-owner-app"],
    rows: () => [
      [
        "the tool script runs after its file",
        "script -q /dev/null agent-desktop click @s1:e2 --headed",
      ],
      ["the tool parallel's template runs", "parallel agent-desktop click --headed ::: @s1:e2"],
    ],
  },
]
