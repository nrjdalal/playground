import { z } from "zod"

// By relative path, as owner.ts imports, so a test outside the package type-checks it.
import { defineSettings } from "./settings"

const repo = z
  .string()
  .regex(/^(?:[A-Za-z0-9-]+\/[A-Za-z0-9._-]+)?$/, "a repository as owner/name, or empty for unset")

// The repositories the factory works in, each empty until set, so no default names one: where its pull requests land (unset, the checkout's origin), the public ones its guards keep private text out of (unset, the checkout's origin), and the archive the trace ratchet counts links to (unset, the trace ratchet counts nothing).
export const factorySettings = defineSettings({
  "factory.archiveRepo": {
    default: "",
    description:
      "The archive repository: a link to it is private history, so the trace ratchet counts it and no-public-leak refuses it in a public write.",
    schema: repo,
  },
  "factory.deployDomains": {
    default: [],
    description:
      "The domains the factory's Vercel projects serve from: no-raw-vercel passes a deploy's app setting that names a host in one of them or a subdomain, beside PostHog's, and refuses every other host.",
    schema: z.array(z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/, "a domain, lowercase")),
  },
  "factory.publicRepo": {
    default: "",
    description:
      "The public repository, or a list of them, the checkout's origin when unset: no-public-leak refuses a write to one that holds private text, and the trace ratchet reads past each one's own name.",
    schema: z.union([repo, z.array(repo)]),
  },
  "factory.repo": {
    default: "",
    description:
      "The repository the factory's pull requests land in, the checkout's origin when unset: pr:merge needs GitGuardian's check there, Checks reads its PRs, the roster links a bare PR number into it, and gates.openPrCap counts the pull requests open there, or none while this is unset.",
    schema: repo,
  },
  "factory.shipper": {
    default: "",
    description:
      "The one install that ships, by its machine's short hostname, the name the ship marker carries: ship:freeze and ship:merge refuse on any other install, whose ship-now merges this install's sweep ships; empty, any install ships, one at a time by the marker.",
    schema: z
      .string()
      .regex(/^[A-Za-z0-9-]*$/, "a machine's short hostname, or empty for any install"),
  },
})
