// A step's proof that its own action did what it names: a reading before the action, the action, and a reading after it, so a state that was already true never passes a step.
export type Proof<R> = {
  act: () => Promise<void> | void
  after: () => Promise<R> | R
  before: () => Promise<R> | R
  // Pure: what is wrong with the change from before to after, or null when it is the one the step names.
  change: (before: R, after: R) => string | null
}

// The gate's own action could not run (a job that would not stop, a push that failed), so the step says nothing of the build; the step it stops reads INCONCLUSIVE while this machine's load is over the gate's refuse line, else FAIL.
export class CouldNotAct extends Error {}

// Runs a proof and judges it: a step whose two readings are equal fails whatever its own change says.
export const prove = async <R>({
  act,
  after,
  before,
  change,
}: Proof<R>): Promise<{ detail: string; ok: boolean }> => {
  const was = await before()
  await act()
  const now = await after()
  const wrong =
    change(was, now) ??
    (Bun.deepEquals(was, now)
      ? `the step changed nothing: it read ${JSON.stringify(now)} before its action too`
      : null)
  return { detail: wrong ?? "", ok: wrong === null }
}

// exit is install.sh's, null until it has run.
export type InstallReading = { exit: number | null; left: string[] }

// Pure: the install finished on exit 0 with nothing left for the user.
export const installChange = (_: InstallReading, { exit, left }: InstallReading): string | null =>
  exit === 0 && !left.length
    ? null
    : `exit ${exit ?? -1}${left.length ? `; left for you: ${left.join(" | ")}` : ""}`

export type AlphaReading = { alpha: boolean; firstRun: boolean }

// Pure: Alpha came to the page, which showed first run and no Alpha before Continue.
export const alphaChange = (before: AlphaReading, after: AlphaReading): string | null =>
  before.alpha
    ? "Alpha showed before first run's Continue"
    : !before.firstRun
      ? "the page showed neither first run nor Alpha before Continue"
      : after.alpha
        ? null
        : after.firstRun
          ? "first run still showed after 120s of Continue"
          : "no Alpha on /dashboard after 120s"

// Pure: one more pull request opened than before the task was typed.
export const routeChange =
  (waitMs: number) =>
  (before: number, after: number): string | null =>
    after > before ? null : `no gh pr create in ${waitMs / 1000}s`

// Pure: the dispatcher's row showed a reading from the install's own job, then went over to the one the step wrote, fiveHour the 5-hour window's used percent, shown as used or as left.
export const usageChange =
  (fiveHour: number) =>
  (before: string | null, after: string | null): string | null =>
    before === null
      ? "no usage reading on the dispatcher's row before the step restarted its job"
      : after === null
        ? "no usage reading on the dispatcher's row"
        : new RegExp(`\\b(${fiveHour}|${100 - fiveHour})%`).test(after)
          ? null
          : `the dispatcher's row never took the new reading, ${fiveHour}% of the 5-hour window used: it reads ${after}`

// broken is each script the group shows Down or Failing, by its name; listed is whether the page shows the group.
export type ScriptsReading = { broken: string[]; failing: string[]; listed: boolean }

// Pure: the script the step stopped showed broken and is no longer, and none reads Failing.
export const scriptsChange =
  (script: string) =>
  (before: ScriptsReading, after: ScriptsReading): string | null =>
    !after.listed
      ? "no Scripts group on /dashboard"
      : after.failing.length
        ? `Failing: ${after.failing.join(" | ")}`
        : !before.broken.includes(script)
          ? `${script} never showed as down once it was stopped`
          : after.broken.includes(script)
            ? `${script} still shows as down once it was started again`
            : null

// moved is the head the supervisor last logged main moving to, canary whether it ever rolled on canary, upstream the branch upstream.sh names.
export type FollowsReading = { canary: boolean; moved: string | null; upstream: string }

// Pure: the supervisor logged a move of main after the step's push to it, and none of canary, which the step pushed to too.
export const followsChange = (before: FollowsReading, after: FollowsReading): string | null =>
  after.upstream !== "main" || after.canary
    ? `upstream.sh reads ${after.upstream || "nothing"}${after.canary ? "; supervisor.log rolled on canary" : ""}`
    : after.moved === before.moved
      ? "supervisor.log names no move of main after a push to it"
      : null
