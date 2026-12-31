import { z } from "zod"

// By relative path, as settings.ts imports, since tests outside the package import this file.
import { defineSettings } from "./settings"

// What each machine is, keyed by machine, since ops-ext-sync copies one login's settings to every machine, so a bare role would make them all peers.
export const machineSettings = defineSettings({
  "machine.role": {
    default: {},
    description:
      "Each machine's role by its short hostname (hostname -s): peer for one that works for the main machine, where playground doctor reads the tools and jobs it has no use for as not needed and playground bot send refuses; one not named here is factory.",
    schema: z.record(
      z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, "a machine's short hostname"),
      z.enum(["factory", "peer"]),
    ),
  },
})
