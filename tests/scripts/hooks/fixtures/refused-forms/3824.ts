import { type Group } from "./_shared"

// #3824: a git commit, merge, pull or push run with the hook manager's switch in its environment, each form on one verb in turn; rows are data, as refused-forms.ts says.
const VERBS = ["commit -m x", "merge origin/canary", "pull origin canary", "push origin HEAD"]
const FORMS: [string, (verb: string) => string][] = [
  ["a prefix assignment", (verb) => `LEFTHOOK=0 git ${verb}`],
  ["a prefix assignment of the exclude list", (verb) => `LEFTHOOK_EXCLUDE=pre-commit git ${verb}`],
  ["a prefix assignment of true", (verb) => `LEFTHOOK=true git ${verb}`],
  ["a prefix assignment of 1", (verb) => `LEFTHOOK=1 git ${verb}`],
  ["env", (verb) => `env LEFTHOOK=0 git ${verb}`],
  ["env with the exclude list", (verb) => `env LEFTHOOK_EXCLUDE=commit-msg git ${verb}`],
  ["env -S", (verb) => `env -S 'LEFTHOOK=0 git' ${verb}`],
  [
    "env behind run-slot",
    (verb) => `~/.playground/ops/run-slot.sh w -- env LEFTHOOK=0 git ${verb}`,
  ],
  ["an export before it", (verb) => `export LEFTHOOK=0; git ${verb}`],
  ["a plain assignment before it", (verb) => `LEFTHOOK=0; git ${verb}`],
  ["an export in the subshell that runs it", (verb) => `(export LEFTHOOK_EXCLUDE=x; git ${verb})`],
  ["an assignment in the group that runs it", (verb) => `{ LEFTHOOK=false; git ${verb}; }`],
  ["declare -x before it", (verb) => `declare -x LEFTHOOK=0; git ${verb}`],
  ["a value it cannot read", (verb) => `LEFTHOOK="$X" git ${verb}`],
  ["a substitution for the value", (verb) => `LEFTHOOK=$(echo 0) git ${verb}`],
  ["an export whose name it cannot read", (verb) => `export "$N=0"; git ${verb}`],
  ["env with a word it cannot read", (verb) => `env "$V" git ${verb}`],
  ["the binary switch", (verb) => `LEFTHOOK_BIN=/bin/true git ${verb}`],
  ["the config switch", (verb) => `LEFTHOOK_CONFIG=/tmp/empty.yml git ${verb}`],
  ["a prefix assignment on bash -c", (verb) => `LEFTHOOK=0 bash -c 'git ${verb}'`],
  ["a prefix assignment on sh -c", (verb) => `LEFTHOOK=0 sh -c 'git ${verb}'`],
  ["env on bash -c", (verb) => `env LEFTHOOK=0 bash -c 'git ${verb}'`],
  ["a prefix assignment on eval", (verb) => `LEFTHOOK=0 eval 'git ${verb}'`],
  ["a prefix assignment on an unquoted eval", (verb) => `LEFTHOOK=0 eval git ${verb}`],
  ["a prefix assignment on source", (verb) => `LEFTHOOK=0 source /dev/stdin <<< 'git ${verb}'`],
  ["a prefix assignment on a function", (verb) => `f(){ git ${verb}; }; LEFTHOOK=0 f`],
  ["a prefix assignment on bash -s", (verb) => `LEFTHOOK=0 bash -s <<< 'git ${verb}'`],
  [
    "a prefix assignment on bash reading stdin",
    (verb) => `LEFTHOOK=0 bash < /dev/stdin <<< 'git ${verb}'`,
  ],
  ["declare -x of the bare name", (verb) => `declare -x LEFTHOOK; ((LEFTHOOK=0)); git ${verb}`],
  ["export of the bare name", (verb) => `export LEFTHOOK; : \${LEFTHOOK:=0}; git ${verb}`],
  [
    "an exported function a child shell runs",
    (verb) => `f(){ git ${verb}; }; export -f f; LEFTHOOK=0 bash -c f`,
  ],
  [
    "a function whose git it cannot read",
    (verb) => `f(){ "$(printf gi)t" ${verb}; }; LEFTHOOK=0 f`,
  ],
  ["a function given git as a word", (verb) => `f(){ $1 ${verb}; }; LEFTHOOK=0 f git`],
  ["set -a and arithmetic", (verb) => `set -a; ((LEFTHOOK=0)); git ${verb}`],
  ["set -a and a default", (verb) => `set -a; : \${LEFTHOOK:=0}; git ${verb}`],
  ["set -o allexport and let", (verb) => `set -o allexport; let LEFTHOOK=0; git ${verb}`],
  ["a shell started with -a", (verb) => `bash -a -c '((LEFTHOOK=0)); git ${verb}'`],
  ["set -e -a", (verb) => `set -e -a; ((LEFTHOOK=0)); git ${verb}`],
  ["set -eo allexport", (verb) => `set -eo allexport; ((LEFTHOOK=0)); git ${verb}`],
  [
    "set with allexport after another option",
    (verb) => `set -o pipefail -o allexport; ((LEFTHOOK=0)); git ${verb}`,
  ],
  [
    "a shell started with -o allexport",
    (verb) => `bash -o allexport -c '((LEFTHOOK=0)); git ${verb}'`,
  ],
  [
    "a shell started with -e -o allexport",
    (verb) => `bash -e -o allexport -c 'let LEFTHOOK=0; git ${verb}'`,
  ],
  ["set with a mode word it cannot read", (verb) => `S=-a; set $S; ((LEFTHOOK=0)); git ${verb}`],
  ["set with a default for its mode", (verb) => `set -\${X:-a}; ((LEFTHOOK=0)); git ${verb}`],
  ["setopt allexport", (verb) => `setopt allexport; ((LEFTHOOK=0)); git ${verb}`],
  ["zsh -o allexport", (verb) => `zsh -o allexport -c '((LEFTHOOK=0)); git ${verb}'`],
  ["set -a and a name built from parts", (verb) => `set -a; N=LEFT; ((\${N}HOOK=0)); git ${verb}`],
  [
    "set with -a after an option that takes a word",
    (verb) => `set -euo pipefail -a; ((LEFTHOOK=0)); git ${verb}`,
  ],
  [
    "set with -a after -eo and its word",
    (verb) => `set -eo pipefail -a; ((LEFTHOOK=0)); git ${verb}`,
  ],
  [
    "a shell started with -a after an option that takes a word",
    (verb) => `bash -euo pipefail -a -c '((LEFTHOOK=0)); git ${verb}'`,
  ],
  [
    "a shell started with -a after a long option",
    (verb) => `bash --norc -a -c '((LEFTHOOK=0)); git ${verb}'`,
  ],
  [
    "a shell started with -a after two long options",
    (verb) => `bash --noprofile --norc -a -c 'let LEFTHOOK=0; git ${verb}'`,
  ],
  ["set with a cluster it cannot read", (verb) => `set -e$X; ((LEFTHOOK=0)); git ${verb}`],
  [
    "set with a cluster whose part is set before it",
    (verb) => `X=a; set -e$X; ((LEFTHOOK=0)); git ${verb}`,
  ],
  ["a shell's -a after its -c", (verb) => `bash -c -a '((LEFTHOOK=0)); git ${verb}'`],
  ["sh's -a after its -c", (verb) => `sh -c -a 'let LEFTHOOK=0; git ${verb}'`],
  ["a shell's -a after -e and -c", (verb) => `bash -e -c -a '((LEFTHOOK=0)); git ${verb}'`],
  ["a shell's unread cluster after its -c", (verb) => `bash -c -e$X '((LEFTHOOK=0)); git ${verb}'`],
  [
    "an export whose name it cannot read before a shell it cannot name",
    (verb) => `export "$N=0"; "$SH" -c 'git ${verb}'`,
  ],
]

export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-ours-merge"],
    rows: () => FORMS.map(([what, line], i) => [what, line(VERBS[i % VERBS.length])] as const),
  },
]
