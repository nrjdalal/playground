import { z } from "zod"

// By relative path, as settings.ts imports, since tests outside the package import this file.
import { defineSettings } from "./settings"

// run-slot's knobs: how many CPU lanes each machine has, how often its waiting runs look, how many runs that mostly wait on a model may hold a slot at once, counted apart from the CPU slots, the other factories on this machine whose heavy runs count against them, how many Playground runs may hold a CPU slot at once, and the job whose hours keep an org's runs a lane.
export const slotSettings = defineSettings({
  "slots.lanes": {
    default: {},
    description:
      "How many CPU lanes run-slot opens, 4 to 6, by the machine's short hostname (hostname -s): a machine with no entry has 4. The lanes past the first open while the load, the CPU and the memory allow, and one lane's 2 units stay for small runs, so 4 lanes hold 3 medium runs and 6 hold 5.",
    schema: z.record(
      z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, "a machine's short hostname"),
      z.number().int().min(4).max(6),
    ),
  },
  "slots.lookSeconds": {
    default: {},
    description:
      "The seconds between two looks of the first 3 runs in run-slot's queue, the next to start and the oldest, 3 to 15, by the machine's short hostname (hostname -s), so a busy machine with cores to spare fills a freed lane within seconds. Every other run, and each one on a machine with no entry, looks every 15 s, or every 30 s behind the first once it has waited 5 minutes. Each look costs CPU, more with a longer queue.",
    schema: z.record(
      z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, "a machine's short hostname"),
      z.number().int().min(3).max(15),
    ),
  },
  "slots.modelBound": {
    default: 2,
    description:
      "How many runs that mostly wait on a model (run-slot.sh <who> --model-bound -- <command>, such as a parity replay) hold a slot at once, counted apart from the CPU slots, so one never holds a CPU slot while its CPU idles.",
    schema: z.number().int().min(1).max(16),
  },
  "slots.peers": {
    default: [],
    description:
      "The ops folders of other factories on this machine, each an absolute path: run-slot counts each live holder of their run slots against this factory's load units, and spawn.sh's load gate counts their starts beside its own, both reading only.",
    schema: z.array(z.string().regex(/^\/.+/, "an absolute path")),
  },
  "slots.playgroundRuns": {
    default: 2,
    description:
      "How many heavy Playground runs (a run for this repo's own work, by its session's roster entry and the folder it names) hold one of run-slot's CPU slots at once: a run past it waits in the queue, while an org's or ZeroStarter's run starts beside them.",
    schema: z.number().int().min(1).max(4),
  },
  "slots.windowJob": {
    default: "",
    description:
      "The jobs.json row whose config.hours and daysOff hold an org's window, empty for none: while it stands, run-slot keeps an org's runs a free lane and spawn.sh gives a start in an org's checkout the priority path, though not focus.",
    schema: z.string().regex(/^(?:[a-z0-9][a-z0-9-]*)?$/, "a job's name, or empty"),
  },
})
