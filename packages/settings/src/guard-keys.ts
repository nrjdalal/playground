// The settings keys a guard reads to allow or deny a call, github.reviewerRepos and github.reviewers, which decide whose verdict passes the merge gate, yard.logReaders, which lets a bot read the dispatcher's log, wa.alert, the number each alert reaches beside the owner's, wa.alertCheck, the checker ops-wa runs, wa.device and wa.owner, the number ops-wa links as and the one it takes orders from, and wa.guestPolicy and wa.replyPolicy, the policy lines ops-wa hands the dispatcher, A to Z: no-extensions-write refuses a session's write of each (its GUARD_KEYS, which its test holds equal to this list), and of every jobs.<name>, but the Ops lead's set of glm.readOnlyLoad5 or of a job's interval alone (its tunes()), and a guard decision's Approve in the Inbox is the owner's way to set one, beside the owner's own WhatsApp message and yes (ADR 0035).
export const GUARD_SETTING_KEYS = [
  "ext.links",
  "ext.order",
  "ext.repos",
  "factory.archiveRepo",
  "factory.deployDomains",
  "factory.publicRepo",
  "github.pollMinutes",
  "github.reviewerRepos",
  "github.reviewers",
  "glm.readOnlyLoad5",
  "live.branch",
  "owner.names",
  "paths.codeRoot",
  "sessions.aliases",
  "sessions.names",
  "slack.gatedSends",
  "usage.keychainService",
  "wa.alert",
  "wa.alertCheck",
  "wa.device",
  "wa.guestPolicy",
  "wa.owner",
  "wa.replyPolicy",
  "yard.logReaders",
] as const

export type GuardSettingKey = (typeof GUARD_SETTING_KEYS)[number]

// Each hook scripts/factory-settings.json or scripts/hooks/guards.ts registers, A to Z, which tests/scripts/hooks/guards.test.ts holds equal to theirs. A rule or a skill that names one waits for the owner's accept (items.ts, ownerAccepts).
export const GUARD_HOOKS = [
  "after-compact",
  "after-resume",
  "guards",
  "no-bare-slack-link",
  "no-chat-question",
  "no-desktop-owner-app",
  "no-env-dump",
  "no-extension-repo-write",
  "no-extensions-write",
  "no-false-green",
  "no-glm-heavy-path",
  "no-headed-browser",
  "no-headless-login",
  "no-hidden-program",
  "no-keepalive-watcher",
  "no-kill-by-name",
  "no-linear-ticket",
  "no-live-sign-in",
  "no-mac-web-build",
  "no-main-checkout",
  "no-off-palette-label",
  "no-ours-merge",
  "no-outside-pr-code",
  "no-playground-leak",
  "no-prepare-write",
  "no-prompt-stop",
  "no-protected-push",
  "no-public-leak",
  "no-raw-delete",
  "no-raw-spawn",
  "no-raw-vercel",
  "no-raw-wa",
  "no-release-comment",
  "no-roster-write",
  "no-sleep-poll",
  "no-stash",
  "no-unslotted-run",
  "rules",
  "session-state",
  "writing-first",
] as const

// What decides who reads a session's log or the owner's data: the relay's two lists of reads (api/hono/src/lib/relay/protocol.ts) and the command that makes a bot.
const READ_GRANTS = ["BOT_GETS", "RELAY_GETS", "yard bot add"]

// A hook named by one plain word counts only as its file or alone in backticks, since prose says guards and rules of other things.
const GUARD_WORDS = [
  ...GUARD_HOOKS.flatMap((name) => (name.includes("-") ? [name] : [`${name}.ts`, `\`${name}\``])),
  ...GUARD_SETTING_KEYS,
  ...READ_GRANTS,
].map((word) => word.toLowerCase())

// Pure: whether a file can run: its git mode is any but a plain file's (a program's, a link's, a submodule's), it starts with #!, or its name says so, which in a skill's folder is every name but a plain text's or an image's, since a session runs what the skill names, and elsewhere a code ending.
export const canRun = (
  name: string,
  { mode, text = "" }: { mode: string; text?: string },
  inSkill: boolean,
): boolean =>
  mode !== "100644" ||
  text.startsWith("#!") ||
  (inSkill
    ? !/\.(?:gif|jpg|md|png|svg|txt|webp)$/i.test(name)
    : /\.(?:bash|cjs|cts|jsx?|mjs|mts|py|sh|tsx?|zsh)$/i.test(name))

// Pure: whether a text names a guard, a setting one reads or a read grant, in any case and across a line break.
export const namesGuard = (text: string): boolean => {
  const flat = text.toLowerCase().replace(/\s+/g, " ")
  return GUARD_WORDS.some((word) => flat.includes(word))
}
