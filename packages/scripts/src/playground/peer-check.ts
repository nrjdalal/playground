// playground doctor's peer lines: what a machine that runs workers needs, read over ssh, one line per need, ok or MISSING with its fix.
import { join } from "node:path"

import { orgOf } from "@packages/config/org"
import {
  accountKey,
  accountSettings,
  accountsOf,
  readPolicyOrDefaults,
  settingValue,
} from "@packages/settings"
import { parse } from "dotenv"

import type { Check } from "./doctor"
import { EXTENSIONS_ROOT, type PeerRun, READ_MS, spawnPeerRun, ssh } from "./peer-sync"

// The launch PATH spawn.sh puts before a peer call (PEER_ENV in scripts/spawn.sh), since ssh hands a command the system PATH alone, and the peer shell expands $HOME.
export const LAUNCH_PATH = 'PATH="$HOME/.bun/bin:$PATH"'

export type PeerNeeds = {
  claudeEmails: string[]
  keychainService: string
  reviewers: boolean
}

// The secret store's own program, called by name as spawn.sh's launch line calls it: the Mac's, or on Linux the stand-in link-skills.sh links into ~/.bun/bin.
const SECURITY = "security"
// the peer's own home, which its shell expands inside the quotes (a ~ after = stays unexpanded in zsh and dash)
const REVIEWER_GH = '"$HOME"/.playground/gh-reviewer'

// Each need of the named peer as its remote words and its fix.
const needs = (peer: string, { claudeEmails, keychainService, reviewers }: PeerNeeds) => {
  const list: { fix: string; name: string; words: string[][] }[] = claudeEmails.map((email) => ({
    fix: `playground accounts add on that machine, which keeps ${email}'s token under ${keychainService}`,
    name: `claude token ${email}`,
    words: [[SECURITY, "find-generic-password", "-s", keychainService, "-a", email]],
  }))
  list.push(
    {
      fix: "gh auth login, then gh auth setup-git, on that machine",
      name: "github login",
      words: [
        ["gh", "auth", "status", "-h", "github.com"],
        ["git", "config", "--get-all", "credential.https://github.com.helper"],
      ],
    },
    {
      fix: "git config --global user.name and user.email on that machine",
      name: "git identity",
      words: [
        ["git", "config", "user.name"],
        ["git", "config", "user.email"],
      ],
    },
    {
      fix: `playground owner-run ext-init --on ${peer}`,
      name: "login extension",
      words: [["test", "-s", `${EXTENSIONS_ROOT}/login`]],
    },
  )
  if (reviewers)
    list.push({
      fix: `GH_CONFIG_DIR=~/.playground/gh-reviewer gh auth login --insecure-storage on that machine, as the reviewer login`,
      name: "reviewer github login",
      words: [["env", `GH_CONFIG_DIR=${REVIEWER_GH}`, "gh", "auth", "status", "-h", "github.com"]],
    })
  return list
}

// One line per need for each peer, in the order the peers and needs are listed; a peer ssh cannot reach gets one MISSING line.
export const peerChecks = async (
  peers: { name: string; target: string }[],
  key: string | undefined,
  wanted: PeerNeeds,
  run: PeerRun = spawnPeerRun,
): Promise<Check[]> =>
  (
    await Promise.all(
      peers.map(async ({ name, target }): Promise<Check[]> => {
        const reached = await run(ssh(key, target, ["true"]), READ_MS)
        if (reached.code !== 0)
          return [
            {
              detail: `fix: reach it by ssh as ${target} (${reached.out.trim().split("\n")[0] || `exit ${reached.code}`})`,
              name: `peer ${name}`,
              status: "MISSING",
            },
          ]
        return Promise.all(
          needs(name, wanted).map(async ({ fix, name: need, words }): Promise<Check> => {
            for (const word of words) {
              const read = await run(ssh(key, target, ["env", LAUNCH_PATH, ...word]), READ_MS)
              if (read.code !== 0)
                return { detail: `fix: ${fix}`, name: `peer ${name} ${need}`, status: "MISSING" }
            }
            return { detail: "found", name: `peer ${name} ${need}`, status: "ok" }
          }),
        )
      }),
    )
  ).flat()

// The peer lines for the folder whose .env names the peers (the Dashboard's checkout, as update reads them), against the Claude accounts, the Keychain service and the reviewer logins this machine's settings name, after one machines line that names what the System page sums; the machines line alone while no peers are named, and one MISSING line alone when the peers or the settings do not read.
export const peerLines = async (
  envDir: string,
  data: string,
  run: PeerRun = spawnPeerRun,
): Promise<Check[]> => {
  const unread = (why: string): Check[] => [
    { detail: `fix: ${why}`, name: "peer check", status: "MISSING" },
  ]
  const file = Bun.file(join(envDir, ".env"))
  let cluster
  try {
    cluster = orgOf((await file.exists()) ? parse(await file.text()) : {}).cluster
  } catch (error) {
    return unread(`${envDir}/.env's PLAYGROUND_PEERS does not read: ${(error as Error).message}`)
  }
  if (!cluster.peers.length)
    return [
      {
        detail: "this machine only: PLAYGROUND_PEERS in .env adds a machine to sum",
        name: "machines",
        status: "ok",
      },
    ]
  const read = readPolicyOrDefaults(data)
  if (read.refusal !== undefined) return unread(read.refusal)
  const settings = read.settings
  const lines = await peerChecks(
    cluster.peers,
    cluster.key,
    {
      claudeEmails: accountsOf(accountSettings.get(settings, "usage.accounts"), "claude").map(
        accountKey,
      ),
      keychainService: accountSettings.get(settings, "usage.keychainService"),
      reviewers: ((settingValue(settings, "github.reviewers")?.value ?? []) as string[]).length > 0,
    },
    run,
  )
  const names = ["this machine", ...cluster.peers.map((peer) => peer.name)]
  return [{ detail: `sums ${names.join(", ")}`, name: "machines", status: "ok" }, ...lines]
}
