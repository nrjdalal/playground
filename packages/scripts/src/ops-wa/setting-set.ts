import { join } from "node:path"

import {
  checkSetting,
  guardedSetting,
  loginOf,
  resetSetting,
  resolveKey,
  setSetting,
  settingFields,
  settingRows,
  settingsFor,
  settingValue,
  shownValue,
} from "@packages/settings"

import { valueOf } from "../playground/value"
import { keptMessage, wordHashes, wordKey } from "./alert-set"
import { readOwn, writeOwn } from "./habits"
import { seedAlert } from "./seed"

// confirm.json, ops-wa's alone: the one setting a guarded key waits to apply on, until the owner's yes within CONFIRM_MS (ADR 0035); a session's proposal of a set (ADR 0041) or a reset (ADR 0049) or its step (ADR 0048) waits there too, its id the question's own
export const confirmFile = (dir: string) => join(dir, "confirm.json")
export const CONFIRM_MS = 10 * 60_000
// a waiting step (ADR 0048) holds no key, so an ops-wa from before steps reads none waiting; name is how the owner reads it
type Setting = { key: string; value: string }
// a waiting reset holds no value, so an ops-wa from before resets settles none; reset is what its question said the key then reads
type Reset = { key: string; reset: string }
type Step = { name: string; on?: string; step: string }
// lines: the ids of ops-wa's own lines about the question after it, which a plain yes to a proposal counts as the proposal's
// last: when ops-wa's last line about the question went out, which a plain yes or no must be typed after (ADR 0051)
// question: the question as it went out, which ops-wa repeats to a yes or a no it cannot tie to it (ADR 0050)
type Pending = {
  at: number
  id: string
  last: number
  lines?: string[]
  proposed?: true
  question: string
} & (Reset | Setting | Step)
// confirm.json as read, any field of either kind or none
type Kept = Partial<
  Reset &
    Setting &
    Step & {
      at: number
      id: string
      last: number
      lines: string[]
      proposed: true
      question: string
    }
>

// sent.json, the sender's chain's: each new message ops-wa sent the owner, by its id and time, the last 50, so a plain answer to a proposal can tell whether the proposal's own messages are all he got since his previous typed one (ADR 0041); an edit, a delete, a reaction and a pin add no message, so none is kept
export const sentFile = (dir: string) => join(dir, "sent.json")
export type NewMessage = { at: number; id: string }

// ran.json: the ids of the last 50 result lines of a step's run, which ask nothing, so a plain yes to a proposal counts none of them as another message (ADR 0048); a yes that quotes one still settles nothing
const ranFile = (dir: string) => join(dir, "ran.json")

// What the bridge knows of an owner's answer: the id of the message it quotes, when he typed his message before it, and when he typed this one, none when WhatsApp gave no time
export type Answered = { quoted?: string; since?: number; typed?: number }

// One step at a time for every read and write of confirm.json, so two asks that land together cannot both find no confirm waiting
let chain: Promise<unknown> = Promise.resolve()
const serial = <T>(step: () => Promise<T>): Promise<T> => {
  const run = chain.then(step)
  chain = run.catch(() => {})
  return run
}

// The keys that name the channel which proves the owner, which never change through that channel (ADR 0035)
const CHANNEL_KEYS = new Set(["wa.device", "wa.owner"])

// Whether the value's words stand in a row in the message's words, so a value the owner did not write is refused.
export const holds = (words: string[], value: string, key: Buffer) => {
  const want = wordHashes(value, key)
  if (!want.length) return false
  for (let i = 0; i + want.length <= words.length; i++)
    if (want.every((hash, k) => words[i + k] === hash)) return true
  return false
}

const quoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`
// A value as the owner reads it: a string as it stands, masked to its last 4 where the setting is masked, anything else, the empty string too, as JSON.
const shown = (key: string, value: unknown) => {
  const seen = shownValue(key, value) ?? null
  return typeof seen === "string" && seen ? seen : JSON.stringify(seen)
}
const masked = (name: string) => settingFields().some((row) => row.key === name && row.field.masked)

// The login's own row of a key, under any of its names.
const ownRow = (data: string, name: string) =>
  settingRows(data).find(
    (row) => row.scope === loginOf(data) && (resolveKey(row.key) ?? row.key) === name,
  )

// The line that undoes an owner's set or reset: a guarded key's asks ops-wa again, so a session can run it as printed; a masked key takes no proposal and any other key needs none, so theirs writes with its reason.
const undoOf = (name: string, old: { value: unknown } | undefined, why: string) =>
  `playground settings ${old ? `set ${name} ${quoted(JSON.stringify(old.value))}` : `reset ${name}`} ${guardedSetting(name) && !masked(name) ? "--propose" : `--reason ${quoted(why)}`}`

// Sets a key at the login's scope as the owner's act, as the Inbox's Approve writes it, and gives the undo: the old value's set, or a reset when the scope held none; id is the owner's message that held the value, or, for a proposal, the question his yes answered.
export function applyOwnerSetting(
  data: string,
  key: string,
  text: string,
  id: string,
  proposed = false,
) {
  const scope = loginOf(data)
  const name = resolveKey(key) ?? key
  const old = ownRow(data, name)
  const reason = proposed
    ? `the owner's WhatsApp yes to the question ${id} confirmed it`
    : `the owner's WhatsApp message ${id} asked for it`
  const set = setSetting(
    data,
    { key, scope, value: valueOf(text) },
    { actor: "ops-wa", author: "owner", inboxRef: null, reason },
  )
  if (!set.ok) throw new Error(set.message)
  if (set.key === "wa.alert" && set.value) seedAlert(data, String(set.value), Date.now())
  return {
    log: `ops-wa: ${set.key} set ${proposed ? "on the owner's yes to the question" : "from the owner's message"} ${id}; it was ${old ? shown(set.key, old.value) : "unset"}`,
    undo: undoOf(
      set.key,
      old,
      `undo of the owner's WhatsApp ${proposed ? "yes to the question" : "message"} ${id}`,
    ),
  }
}

// A reset of a key at the login's scope (ADR 0049): what the key then reads, which the question names, and the reset itself on the owner's yes, refused when the key would by then read anything else.
export const ownerResets = (data: string) => {
  const reads = (name: string) => {
    if (!resolveKey(name)) throw new Error(`no setting ${name}, so it has no default to go back to`)
    if (!ownRow(data, name))
      throw new Error(`${name} has no value at your login's scope, so there is nothing to reset`)
    const login = loginOf(data)
    const rest = settingRows(data).filter(
      (row) => row.scope !== login || resolveKey(row.key) !== name,
    )
    const [afterReset, schemaDefault] = [rest, []].map((rows) =>
      shown(name, settingValue(settingsFor(rows, login), name)?.value),
    )
    return afterReset === schemaDefault
      ? `its default, ${afterReset}`
      : `${afterReset}, which another scope sets`
  }
  return {
    apply: (name: string, asked: string, id: string) => {
      const now = reads(name)
      if (now !== asked) throw new Error(`it would now go to ${now}, so ask again`)
      const old = ownRow(data, name)
      const reset = resetSetting(
        data,
        { key: name, scope: loginOf(data) },
        {
          actor: "ops-wa",
          author: "owner",
          inboxRef: null,
          reason: `the owner's WhatsApp yes to the question ${id} confirmed it`,
        },
      )
      if (!reset.ok) throw new Error(reset.message)
      return {
        log: `ops-wa: ${name} reset on the owner's yes to the question ${id}; it was ${shown(name, old?.value)}`,
        undo: undoOf(name, old, `undo of the owner's WhatsApp yes to the question ${id}`),
      }
    },
    reads,
  }
}

export type SettingSetIo = {
  // sets the key as the owner's act, its log line and undo back
  apply: (
    key: string,
    value: string,
    id: string,
    proposed?: boolean,
  ) => { log: string; undo: string }
  dir: string
  log: (line: string) => void
  now: () => number
  // one line to the owner's WhatsApp, the id of the message it sent back; keep writes the question as open before any other send runs, so none lands between
  question: (line: string, keep: (id: string) => Promise<void>) => Promise<string | undefined>
  // the question again, to a yes or a no it cannot be tied to, the ids of its messages back; it never counts as the dispatcher's answer to that message
  repeat: (line: string) => Promise<readonly string[]>
  resets: ReturnType<typeof ownerResets>
  // owner-run's steps, which an io that takes settings alone leaves out
  steps?: {
    ask: (step: string, on?: string) => Promise<{ name: string; question: string }>
    run: (step: string, on?: string) => Promise<string>
    tell: (line: string) => Promise<readonly string[]>
  }
  // one line to the owner's WhatsApp
  // the ids of the messages the line went out as, where the sender gives them
  tell: (line: string) => Promise<readonly string[] | void>
}

async function applied(io: SettingSetIo, what: Reset | Setting, id: string, proposed = false) {
  const { key } = what
  const reset = "reset" in what
  const did = `${reset ? "reset" : "set"} ${key}`
  const { log, undo } = reset
    ? io.resets.apply(key, what.reset, id)
    : io.apply(key, what.value, id, proposed)
  io.log(log)
  await io
    .tell(`${did} ${proposed ? "on your yes" : "from your message"}. to undo: ${undo}`)
    .catch((error: Error) => io.log(`ops-wa: the set line: ${error.message}`))
  return `${did} ${proposed ? "on the owner's yes to the question" : "from the owner's message"} ${id}; to undo: ${undo}`
}

// The confirm that waits now, or undefined once it is settled or its 10 minutes have passed.
export async function openQuestion(dir: string, now: number) {
  const pending = await readOwn<Kept>(confirmFile(dir), {})
  return (pending.key || pending.step) && now - (pending.at ?? 0) < CONFIRM_MS ? pending : undefined
}
const waiting = (io: SettingSetIo) => openQuestion(io.dir, io.now())

// One line naming the confirm that waits, so a second ask is refused in words the session can act on.
const stillWaits = (open: Kept) =>
  `the question on ${open.key ?? open.name} (${open.proposed ? "a session's proposal" : "the owner's own message"}) still waits for the owner's yes or no until ${new Date((open.at ?? 0) + CONFIRM_MS).toISOString().slice(11, 16)}Z, so ask again once it is settled`

const refuseChannelKey = (name: string) => {
  if (CHANNEL_KEYS.has(name))
    throw new Error(
      `${name} names the WhatsApp that proves the owner, so set ${name} on this ${process.platform === "darwin" ? "Mac" : "computer"} by the Inbox card or your own terminal`,
    )
}

// settings set --from-owner-msg: the owner's own kept message of that id must hold the value; a guarded key then waits for the owner's yes on WhatsApp, and any other key applies at once.
export const settingSet = (io: SettingSetIo, id: string, key: string, value: string) =>
  serial(() => askFromMessage(io, id, key, value))

async function askFromMessage(io: SettingSetIo, id: string, key: string, value: string) {
  const name = resolveKey(key) ?? key
  refuseChannelKey(name)
  const hit = await keptMessage(io.dir, id, io.now())
  if (!hit) throw new Error(`no message of the owner's in the last 24 hours has the id ${id}`)
  const secret = await wordKey(io.dir)
  if (!secret) throw new Error("ops-wa has no word key, so no message can be matched")
  if (!holds(hit.words, value, secret))
    throw new Error(`the owner's message ${id} does not hold the value`)
  if (!guardedSetting(key)) return applied(io, { key, value }, id)
  const earlier = await waiting(io)
  // a session's proposal holds until the owner settles it, so the owner's own ask never replaces the question his yes may be on its way to
  if (earlier?.proposed) throw new Error(stillWaits(earlier))
  if (earlier) await io.tell(`the question on ${earlier.key} no longer waits.`)
  const question = `set ${key} to ${shown(key, valueOf(value))}? yes or no`
  await io.tell(question)
  const at = io.now()
  await writeOwn(confirmFile(io.dir), { at, id, key, last: at, question, value } satisfies Pending)
  return `${key} is a key a guard reads: asked the owner on WhatsApp to confirm, and it applies on their yes within ${CONFIRM_MS / 60_000} minutes`
}

// settings set --propose: a session's value for a guarded key, which ops-wa puts to the owner as its confirm question and applies on his yes alone, with the question's id as its reason (ADR 0041). A masked key's question would show its last 4 alone, so his yes could not vouch for the rest, and it goes to an Inbox secret ask instead. With no value it is settings reset --propose, under the same refusals (ADR 0049).
export const settingPropose = (io: SettingSetIo, key: string, value?: string) =>
  serial(() => propose(io, key, value))

async function propose(io: SettingSetIo, key: string, value?: string) {
  const name = resolveKey(key) ?? key
  const reset = value === undefined
  refuseChannelKey(name)
  if (masked(name))
    throw new Error(
      reset
        ? `${name} is masked, so no proposal changes it: post an Inbox guard decision with no value, which resets it`
        : `${name} is masked, so the owner's question would show its last 4 alone and his yes could not vouch for the rest: ask for it with an Inbox secret ask`,
    )
  if (!guardedSetting(key))
    throw new Error(
      `${name} is no key a guard reads, so no yes is needed: ${reset ? `reset it with playground settings reset ${name}` : `set it with playground settings set ${name} <value>`} --reason <why>`,
    )
  const asked = `asked the owner on WhatsApp to confirm ${name}; it applies on their yes ${CLEARS}`
  if (reset) {
    const reads = io.resets.reads(name)
    await askOwner(io, `reset ${name} to ${reads}? Reply yes or no`, { key: name, reset: reads })
    return asked
  }
  // a key the schema knows is checked now, so the owner is never asked about a value the set would refuse, and is shown the value as it would be stored; an org's jobs.<name> row is checked by the set itself
  let stored = valueOf(value)
  if (resolveKey(key)) {
    const checked = checkSetting(key, stored)
    if (!checked.ok) throw new Error(checked.message)
    stored = checked.value
  }
  await askOwner(io, `set ${name} to ${shown(name, stored)}? Reply yes or no`, { key: name, value })
  return asked
}

// wa.group's question: ops-wa itself found the group and names it to the owner, so his yes vouches for an id no question shows whole (ADR 0055).
const groupAsk = (io: SettingSetIo, question: string, id: string) =>
  serial(async () => {
    await askOwner(io, question, { key: "wa.group", value: id })
    return `asked the owner on WhatsApp about the group; it is read on their yes ${CLEARS}`
  })

const CLEARS = `within ${CONFIRM_MS / 60_000} minutes, and a no, any other typed message from the owner, or ${CONFIRM_MS / 60_000} minutes passing clears it`

// A session's question to the owner, sent only while no other confirm waits, and kept as the one that waits.
async function askOwner(io: SettingSetIo, question: string, what: Reset | Setting | Step) {
  const open = await waiting(io)
  if (open) throw new Error(stillWaits(open))
  const id = await io.question(question, (id) =>
    writeOwn(confirmFile(io.dir), {
      at: io.now(),
      id,
      last: io.now(),
      proposed: true,
      question,
      ...what,
    } satisfies Pending),
  )
  if (!id)
    throw new Error("ops-wa sent the question but WhatsApp gave it no id, so no yes can name it")
}

// owner-run: a session's ask for a listed step, which ops-wa puts to the owner by name and machine and runs on the owner's yes alone (ADR 0048). Its checks reach a peer, so they run before the chain a message's confirm waits on.
export async function ownerRun(io: SettingSetIo, step: string, on?: string) {
  if (!io.steps) throw new Error("this ops-wa runs no step")
  const { name, question } = await io.steps.ask(step, on)
  await serial(() => askOwner(io, question, { name, on, step }))
  return `asked the owner on WhatsApp to run ${name}; it runs on their yes ${CLEARS}, and its result goes to the owner`
}

// A step's run, off the chain and the bridge's queue, so the owner's messages go on while it works: its start and its result line logged, the line told to the owner.
async function runStep(io: SettingSetIo, id: string, { name, on, step }: Step) {
  const steps = io.steps
  if (!steps) return io.log(`ops-wa: ${name} did not run: this ops-wa runs no step`)
  io.log(`ops-wa: ${name} starts on the owner's yes to the question ${id}`)
  const line = await steps.run(step, on).catch((error: Error) => `${name} failed: ${error.message}`)
  io.log(`ops-wa: ${line}`)
  const ids = await steps.tell(line)
  await serial(async () => {
    const { ran = [] } = await readOwn<{ ran?: string[] }>(ranFile(io.dir), {})
    await writeOwn(ranFile(io.dir), { ran: [...ran, ...ids].slice(-50) })
  })
}

// The owner's answers to the question: these apply, "no" drops it, and so does any other message
const YES = new Set(["1", "y", "yes", "yes do it"])
const answer = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "")

// Whether the proposal's own messages, its question and the lines about it, are all ops-wa sent the owner since his previous typed message, so a plain yes can only be answering it.
async function onlyQuestion(io: SettingSetIo, own: string[], since: number) {
  const { messages = [] } = await readOwn<{ messages?: NewMessage[] }>(sentFile(io.dir), {})
  const { ran = [] } = await readOwn<{ ran?: string[] }>(ranFile(io.dir), {})
  return messages.every(
    (sent) => sent.at <= since || own.includes(sent.id) || ran.includes(sent.id),
  )
}

// The owner's next message after the question settles it: a yes within 10 minutes applies the waiting set or reset, and anything else, or a yes after 10 minutes, drops it; it is cleared before a step runs, so no second yes and no restart runs it twice; true when the message was a yes or a no, which goes no further, and false for any other, which goes on as before.
// A yes or no that quotes nothing settles it only when he typed it after ops-wa's last line about the question went out (ADR 0051), and a proposal's only while its question and lines are all he got since his previous typed message; one that quotes a message settles a proposal only when that is the question or a line about it. Any other yes or no settles nothing, leaves it waiting, gets the question again (ADR 0050) and goes on to the dispatcher (ADR 0041).
export const confirm = (
  io: SettingSetIo,
  text: string,
  reaction?: string,
  answered: Answered = {},
) => serial(() => settle(io, text, reaction, answered))

// The owner's settings as ops-wa wires them, the socket's set and propose and the bridge's confirm, each passing every argument on, so cli.ts and the tests run one wiring
export const ownerSettings = (io: SettingSetIo) => ({
  confirm: (text: string, reaction?: string, answered?: Answered) =>
    confirm(io, text, reaction, answered),
  group: (question: string, id: string) => groupAsk(io, question, id),
  ownerRun: (step: string, on?: string) => ownerRun(io, step, on),
  propose: (key: string, value?: string) => settingPropose(io, key, value),
  set: (id: string, key: string, value: string) => settingSet(io, id, key, value),
})

// The waiting question with one more line about it, sent just now
const withLines = (pending: Kept, ids: readonly string[], last: number): Kept => ({
  ...pending,
  last,
  lines: [...(pending.lines ?? []), ...ids],
})

async function settle(
  io: SettingSetIo,
  text: string,
  reaction: string | undefined,
  answered: Answered,
): Promise<boolean> {
  const pending = await readOwn<Kept>(confirmFile(io.dir), {})
  const { id, key, name, on, reset, step, value } = pending
  const run = step && name ? { name, on, step } : undefined
  const change =
    key && value !== undefined
      ? { key, value }
      : key && reset !== undefined
        ? { key, reset }
        : undefined
  const verb = reset === undefined ? "set" : "reset"
  if (!id || (!run && !change)) return false
  // a reaction is no typed yes, so the question still waits, and an emoji, a 👍 meant as yes included, gets one line saying so, whose ids the question keeps as its own, so it is no other message to a plain yes
  if (reaction !== undefined) {
    if (reaction && io.now() - (pending.at ?? 0) < CONFIRM_MS) {
      const ids = await io
        .tell(
          run ? `not run: reply yes to run ${name}` : `not ${verb}: reply yes to ${verb} ${key}`,
        )
        .catch((error: Error) => void io.log(`ops-wa: the reaction line: ${error.message}`))
      if (ids?.length) await writeOwn(confirmFile(io.dir), withLines(pending, ids, io.now()))
    }
    return false
  }
  const said = answer(text)
  const late = io.now() - (pending.at ?? 0) >= CONFIRM_MS
  if (!late && (YES.has(said) || said === "no")) {
    const { at = 0, last = at, proposed } = pending
    const { quoted, since = 0, typed } = answered
    const own = [id, ...(pending.lines ?? [])]
    const settles =
      quoted !== undefined
        ? !proposed || own.includes(quoted)
        : typed !== undefined && typed > last && (!proposed || (await onlyQuestion(io, own, since)))
    if (!settles) {
      if (pending.question) {
        const asked = pending.question.replace(/ (Reply )?yes or no$/, "")
        const ids = await io
          .repeat(
            `I can't tell if that was for this question, so nothing ran: ${asked} Reply to this message with yes or no`,
          )
          .catch((error: Error) => void io.log(`ops-wa: the question again: ${error.message}`))
        if (ids?.length) await writeOwn(confirmFile(io.dir), withLines(pending, ids, io.now()))
      }
      return false
    }
  }
  await writeOwn(confirmFile(io.dir), {})
  if (late || (!YES.has(said) && said !== "no")) return false
  if (said === "no") {
    await io
      .tell(run ? `did not run ${name}.` : `left ${key} as it was.`)
      .catch((error: Error) => io.log(`ops-wa: the no line: ${error.message}`))
    return true
  }
  if (run)
    void runStep(io, id, run).catch((error: Error) =>
      io.log(`ops-wa: the result of ${name}: ${error.message}`),
    )
  if (change)
    await applied(io, change, id, pending.proposed).catch((error: Error) =>
      io
        .tell(`did not ${verb} ${key}: ${error.message}`)
        .catch(() => io.log(`ops-wa: ${key} was not ${verb}: ${error.message}`)),
    )
  return true
}
