# model-eval

`bun run model-eval` runs the standing eval suites against one served local model and adds its row to a private results table.
Every model gets the same box, the same config file and the same sets, and a noisy run is thrown out and rerun, so two rows compare.

```
bun run model-eval http://127.0.0.1:<port> --as <name> [--suite speed,tools] [--config v<N>] [--set <suite>@v<N>]...
bun run model-eval serve <name> --repo <repo> --revision <rev> [--image <@sha256>] [--port <n>] [--need-gib <n>] [--for <n>m|<n>h] [--config v<N>] [-- <vllm flags>]
bun run model-eval serve --stop <name>
```

- `<endpoint>`: the model's vLLM server on loopback, on the box the config names (`box`, its hostname); any other box is refused.
- `--as`: the model's folder name under `~/models`, which names its runs.
- `--suite`: `speed`, `tools` or both (the default). Lessons and replay come in later slices.
- `--config` and `--set`: pin a version; without one, the latest is used (ADR 0015).

While it runs it holds an exclusive `cpu:<box>`, `gpu:<box>` and `model:<box>:<port>` lease in the lease table (`bun run leases`, PG-4095) under its own holder, and refuses another holder's row by naming it.
It always takes `cpu:<box>` and always gives it back, since no container holds it; a row a started container holds, told by its reason, is skipped when it ends at or after this run's window, since a take would set that row's end time to the run's own, and renewed under the container's reason when it ends sooner, so the run never loses it halfway; a row an earlier eval of the holder left is this run's own, so it renews it and gives it back at the end.
The cpu take clashes with the shared lease of a run-slot box run on that box, so an eval refuses while one is in flight, naming that run's holder (`run-slot:<name>:<pid>`); an unreturned one ends by itself within 90 minutes, or `bun run leases release --holder <holder>` gives it back at once.
A run on the peer reaches the table on the main machine by ssh when `MODEL_EVAL_LEASES_SSH` is `<user@host>:<repo path>`, and otherwise holds them in its own machine's table.

It is done when it prints `<name>'s row is in .../results.md`; a busy box or a refused server prints why, writes no row and exits 1.

`serve` starts the model to serve against, on the box the config names, as the runner refuses any other. `<name>` names the container `model-eval-<name>`; the box's HF cache (`~/models/hf`) mounts read-only in the container as `HF_HOME`, so the container serves the weights and the runner reads the tokenizer from the same cache. `--repo` and `--revision` are the Hugging Face repo and revision; `--image` (a `@sha256` digest) and `--port` (default 8000) override the config's `engine.image` and the port, which the runner checks on first run; `--need-gib` refuses to start when the box's MemAvailable is below it or could not be read, and any flags after `--` go straight to `vllm serve`, except one naming a flag the config's `server` pins or serve sets itself (`--model`, `--port`, `--revision`), which serve refuses before it starts. `--config v<N>` pins the version in any position, as it does for the runner.
After the box check it holds this machine's `gpu:<machine>` and `model:<machine>:<port>`, the machine as the lease table names it and never the config's full hostname, and never the cpu, under the holder `model-eval:<name>`, for `--for <n>m|<n>h` (12 hours by default), and refuses a clash naming the holder before it runs any docker command; a refused start, a throw or a signal before the container can exist, a failed pull and a failed run give those back, save the one whose line says the container is still there, which holds them until a stop releases them; a take that fails gives back its own resource too, since the table may have written its row before the call was lost. It pulls the pinned image first and reports running only when the container's `/v1/models` answers on 127.0.0.1; when the wait runs out it reports the container's last log line, then removes the container, and `serve --stop <name>` removes it by name and releases every row its holder holds, refusing with the row's words when one would not go.

## The data folder

Everything the runner reads and writes lives in `~/models/evals/` on the box (`MODEL_EVALS_DIR` moves it), never in git:

| Path                       | Holds                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config/runner/v<N>.json`  | every run condition, the `RunnerConfig` type in `versions.ts`                                                                                                                        |
| `sets/<suite>/v<N>/`       | the set's files and a `manifest.json`, `{"files": {"<name>": "<sha256>"}, "source": {...}}`; a file that differs from its sha256, or one the manifest does not list, refuses the set |
| `runs/<name>/<UTC stamp>/` | each call's raw result, its 1 s samples (`samples-<cell>-r<r>-t<try>.json`) and the run's `row.json`                                                                                 |
| `runs/<name>/gate.json`    | MemAvailable after the model's last clean run, which the next gate compares to                                                                                                       |
| `results.md`               | the table, one row per run                                                                                                                                                           |

A change to a set, its grader or the config is a new version folder beside the old one, and Qwen4-35B-A3B reruns on it before any row compares.

The sets' files:

- `speed`: `decode-2k-r0.jsonl` to `decode-2k-r<runs>.jsonl` (`vllm bench serve`'s custom dataset, `{"prompt", "output_tokens"}` lines; r0 is the warm-up), and `book.txt`, the long-context cells' text, served to llama-benchy on loopback.
- `tools`: `tools.json`, the tool schemas in the chat completions shape (`{name, description, parameters}`), and `items.jsonl`, one `ToolItem` (`tools.ts`) a line.

## Building the sets

```
bun run model-eval:sets --sha <commit> --tools <source.json>
```

It writes both sets under `MODEL_EVALS_DIR` (or `~/models/evals`), each as the next version beside the last, and prints each manifest's sha256, the hash a row records beside the set's version.
Files the latest version already holds write nothing, and two builds at one commit write the same bytes.

- `speed`: the repo's tracked `.md`, `.mdx`, `.ts` and `.tsx` files as they were at `--sha`, cut into 7,000-character pieces (about 2K tokens, estimated). Six prompt files of 64 pieces each, at least the largest cell's n, picked evenly across the tree, each under a header naming its file and offset, so no two prompts share a cached prefix. `book.txt` is the first 640,000 characters of the tree.
- `tools`: `<source.json>`, `{"items": ToolItem[], "tools": ToolSchema[]}`, kept on the box and never in git. Each item's expected path runs through the grader first, and an item that does not grade `pass` refuses the set. Its manifest's `source` names the commit and the source file's sha256.

## Before it runs

`serve` starts the model on the box the config names (any other box is refused), the container `model-eval-<name>` on 127.0.0.1, before the runner checks it.

The runner reads the server's container, the one publishing the endpoint's port, with `docker inspect`, and refuses it when a flag in the config's `server` differs from the container's args, naming each, or when its image is not the `@sha256` digest `engine.image` pins.
The speed suite also refuses a `llamaBenchy.bin` whose `--version` does not name `llamaBenchy.commit`.
The row's engine record comes from the same read: vLLM's `/version`, the image digest, the chat template's sha256 (from `--chat-template` through its mount), the tool and reasoning parsers, the draft method and its token count, and the model's repo and revision (the container's `--revision` when it is a full commit sha, else the sha the HF cache's `refs/<name>` holds for that branch or tag, `refs/main` when it has none, and `unknown` when the ref is missing or holds no sha). The speed suite reads the tokenizer from the snapshot folder of that sha, so it is the one the server runs.
A failed `docker inspect` or an unreadable `/version` refuses with its reason, and a refused run makes no run folder.
When parallel sessions share a per-run resource (a clone, a run folder, a served model's warmup), create it once behind a promise, one promise per run key in a `Map` that every session awaits, since a check-then-create (`existsSync`, then create) from several sessions at once races, and one such race lost a whole eval run.

The box needs the pinned vLLM image (`engine.image`) pulled (serve pulls it), llama-benchy at `llamaBenchy.commit` on `PATH` as `llamaBenchy.bin`, `nvidia-smi`, and `systemctl --user` for the `ci-*` units.

## Gates and throw-outs

- **Gate**, before every run and after it: load5 at most `gate.load5Max`, no `ci-*` unit active, the engine's running and waiting both 0, no GPU compute process but the server container's, and MemAvailable (from /proc/meminfo, what `free -m` shows as available; on the GB10's shared memory, nvidia-smi's per-process memory reads low, so it is no gauge) within `gate.memSlackPct`% of the last clean run. A shut gate rechecks every `gate.recheckMinutes` for up to `gate.waitMinutes`, then the run stops.
- **Sampler**: every 1 s during a run, load1, MemAvailable, the engine's running and waiting, and the GPU's clock, temperature and clocks event reasons.
- **Throw-out**: a failed or timed-out request, a figure the bench result lacks, more running than the run's own concurrency (a foreign request), load1 over `throwOut.loadBench` + `throwOut.loadOver` for `throwOut.loadSeconds` samples in a row (skipped while `loadBench` is null), a clocks event reason inside `throwOut.throttleMask` (an unreadable one counts as every reason), or a failed post-run gate.
- **Retries**: a thrown-out run reruns; a cell thrown out more than `retries` times is flagged `unstable` and has no figures, and a row with more than `noisyAbove` throw-outs is flagged `noisy`.
- **Tokenizer**: when llama-benchy cannot load the model's tokenizer it prints that it fell back to gpt2 and exits 0: that cell then fails with no rerun and has no figures, the row is flagged `no tokenizer` for it, and the run says which tokenizer did not load.

## The suites

**speed**: each `speed.cells` cell `(c, n)` runs the pinned image's `vllm bench serve` on real-text prompts, one warm-up (r0) and `speed.runs` measured runs, repeat r on `decode-2k-r<r>.jsonl`.
The cells share those files, so each call sends a `cache_salt` of its own (the run, cell, repeat and attempt), and no request meets a prefix an earlier call cached.
It passes `--no-oversample`, so a file shorter than the cell's n sends fewer prompts, which count as failed and throw the run out, in place of repeats that would hit the cache.
Figures: 1-stream tok/s (1000 / median TPOT), output tok/s, TTFT p50 and p99.
Then llama-benchy, cold (`--no-cache`) and cached (`--enable-prefix-caching`), `speed.runs` calls of one run each at every `speed.depths` depth, with `speed.pp` new tokens and `speed.tg` out. Figures per depth: prefill tok/s, decode tok/s and TTFT.
Each speed call also prints `draft accept %`, the draft model's accepted over drafted tokens from `/metrics` before and after it, when the server runs a draft.
Neither speed call sends a sampling field, so the server's pin (`--generation-config vllm --override-generation-config`, in the config's `server`) sets sampling for every model, as it does for Claude Code, which sends none either.
Each figure prints its median, min, max and spread, (max - min) / median.

**tools**: every item runs `tools.passes` times, `tools.concurrency` at once, through `/v1/chat/completions` with no sampling field, so the server's pinned sampling applies.
An expected argument lists its allowed values: `null` among them when it may be left out, and `{"$any": true}` when any value passes, for free text such as a Bash description.
Each is graded by BFCL's AST rules in `tools.ts`:

| Outcome                    | When                                                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pass`                     | the expected calls, in any order, all or nothing; or no call for `irrelevance` and `missing_param`                                                         |
| `malformed`                | arguments that are not a JSON object, a call left as markup in the text, an unknown tool, a missing required argument, an unknown argument or a wrong type |
| `wrong_tool`, `wrong_args` | a schema-valid call to another tool, or with values outside the expected ones                                                                              |
| `no_call`, `called`        | no call where one was expected; a call where the model should have answered or asked                                                                       |
| `loop`                     | the same or a similar call (strings trimmed, lowercased, spaces collapsed) 3 times in a row                                                                |
| `force_stop`               | a `multi_turn` item still calling after `tools.maxSteps` turns                                                                                             |
| `wrong_state`              | a `multi_turn` item whose files differ from its `final`                                                                                                    |

A `multi_turn` item runs on its own `files`: Read, Edit and Write answer as Claude Code's do (an Edit before a Read is refused), and any other tool answers from the item's recorded `outputs`. A recorded output answers a call that gives each of its arguments, whatever else the call adds. It passes when its files match `final` and the expected calls appear in order on its path.
An endpoint failure reruns the item up to `retries` times and then counts as `infra`, apart from the model's own outcomes.
The row prints each outcome's count, pass@1 with its Wilson 95% interval, and pass^N for N `tools.passes`, the share of items that passed every pass.
