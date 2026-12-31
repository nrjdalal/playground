import { join } from "node:path"

import { FACTORY_SCOPE } from "@packages/config/inbox"
import { makeScratch, removeScratch } from "@packages/safe-delete"

import { bridge, type Inbox, jidOf, sender, VOTE_SETTLE_MS } from "./bridge"
import type { Card, Terms } from "./cards"
import type { ChatLine } from "./chat"
import { ownFolder } from "./habits"
import { simSocket } from "./sim-socket"

// The WhatsApp app's sandbox: ops-wa's own sender and bridge over a socket in memory (sim-socket.ts) and a deck of made-up cards, so a card shows here as it would on the phone and nothing reaches a real number, a real card or the data folder.

// Made-up numbers from the range kept for fiction.
const OWNER = "+15550100101"
const DEVICE = "+15550100102"

// What a message that answers no card gets back.
const TRY = "nobody reads the sandbox. answer a card instead, such as 1 #i1."

// The deck starts this far back, since each message moves the sandbox's clock on by its typing time.
const HEAD_START_MS = 15 * 60_000

const card = (ref: number, kind: Card["kind"], title: string, preview: Card["preview"]): Card => ({
  answer: null,
  // a name that places by its own suffix, since a machine can give its managers other names
  from: "k3m9px-worker",
  id: `sim-card-${ref}`,
  kind,
  preview,
  ref,
  status: "open",
  title,
  updatedAt: "2026-01-01T00:00:00Z",
})

const ask = (ref: number, title: string, preview: Card["preview"]) =>
  card(ref, "decision", title, { scope: FACTORY_SCOPE, type: "ask", ...preview })

// One card of each shape WhatsApp shows: a yes or no, one of several, any of several, an update, a draft, and one that stays in the Inbox.
const deck = (): Card[] => [
  ask(1, "Turn on the weekly summary?", {
    approve: "Yes, turn it on",
    deny: "Not now",
    text: "It lands every **Monday** at 9 am.\n\n| Day | Items |\n| --- | --- |\n| Mon | 12 |\n| Tue | 7 |",
  }),
  ask(2, "Which colour for the new button?", {
    deny: "None of these",
    options: [{ label: "Blue" }, { label: "Green" }, { label: "Orange" }],
    text: "It sits at the top of the page.",
  }),
  ask(3, "Which reports do you want?", {
    deny: "None",
    multiSelect: true,
    options: [{ label: "Sales" }, { label: "Support" }, { label: "Usage" }],
    text: "Pick as many as you like.",
  }),
  card(4, "update", "The backup finished", {
    scope: FACTORY_SCOPE,
    text: "✅ 1,204 files, 3.2 GB.\n- Took 4 minutes\n- `backup.log` has the list",
  }),
  card(5, "draft", "Reply to the design thread", {
    text: "looks good to me, let's ship it on Thursday",
    to: "the design thread",
  }),
  card(6, "decision", "Accept a new skill", { type: "accept" }),
]

// What the owner does in the sandbox: types a reply, quoting a message or not, or votes on a poll.
export type Act =
  | { kind: "reply"; quote?: string; text: string }
  | { kind: "vote"; of: string; values: string[] }

export type Sim = {
  // the chat after the act, or null when it names no message of this chat, picks its poll does not take, or comes after close
  act: (act: Act) => Promise<ChatLine[] | null>
  // removes the temp folder once the act that runs has ended, since an act would make it again
  close: () => Promise<void>
  lines: ChatLine[]
}

const wordsOf = (line: ChatLine) =>
  line.kind === "text" ? line.text : line.kind === "poll" ? line.name : undefined

export async function openSim(now: () => number = Date.now): Promise<Sim> {
  const scratch = makeScratch("wa-sim-")
  const dir = join(scratch, "whatsapp")
  await ownFolder(dir)
  const lines: ChatLine[] = []
  const cards = deck()
  let clock = now() - HEAD_START_MS
  const { say, sock } = simSocket(jidOf(DEVICE))
  const base = {
    chat: async (line: ChatLine) => void lines.push(line),
    dir,
    log: () => {},
    now: () => clock,
    owner: OWNER,
    sleep: async (ms: number) => void (clock += ms),
  }
  const inbox: Inbox = {
    answer: async (id) => {
      const found = cards.find((c) => c.id === id)
      if (found?.status !== "open") return "it is already settled"
      found.status = "answered"
    },
    open: async () => cards.filter((c) => c.status === "open"),
    terms: async (): Promise<Terms> => ({ hide: [], org: [] }),
  }
  const send = sender({ ...base, device: DEVICE, sock })
  // false until the deck shows, so the sandbox's own opening message gets no answer
  let opened = false
  const watched = bridge({
    ...base,
    assistant: async () => undefined,
    busy: async () => false,
    card: send.card,
    draft: send.draft,
    inbox,
    mark: send.mark,
    on: async () => true,
    pin: send.pin,
    poll: send.poll,
    // the sandbox has no dispatcher, so a message for it stops here and gets a line that says what to try
    relay: async () => {
      if (opened) await send(TRY)
    },
    reply: send,
    stuck: async () => null,
    // a real vote comes encrypted (votes.ts); the sandbox's own holds its picks as plain JSON
    votes: ({ encPayload }, _poll, _creators, _voters, values) => {
      const picked = JSON.parse(new TextDecoder().decode(encPayload ?? undefined)) as string[]
      return values.flatMap((value, i) => (picked.includes(value) ? [i] : []))
    },
    waiting: send.waiting,
  })
  watched.attach(sock)
  const turn = async (message: Record<string, unknown>, settleMs = 0) => {
    clock = Math.max(clock, now())
    say(jidOf(OWNER), message)
    await watched.idle()
    clock += settleMs
    watched.pass()
    await watched.idle()
  }
  clock -= 1
  say(jidOf(OWNER), { conversation: "hi" })
  watched.pass()
  await watched.idle()
  await send("*Working on:* the new button\n*Next:* the weekly summary", "reply", undefined, {
    status: true,
  })
  opened = true
  const play: Sim["act"] = async (act) => {
    if (act.kind === "vote") {
      const poll = lines.find((line) => line.id === act.of)
      if (poll?.kind !== "poll" || act.values.some((value) => !poll.values.includes(value)))
        return null
      // a phone takes one pick on a poll of one answer
      if (poll.selectableCount === 1 && act.values.length > 1) return null
      const encPayload = new TextEncoder().encode(JSON.stringify(act.values))
      await turn(
        {
          pollUpdateMessage: {
            pollCreationMessageKey: { id: act.of },
            vote: { encPayload },
          },
        },
        // a poll of several answers settles a minute after its last vote, which the sandbox's clock skips
        poll.selectableCount === 0 ? VOTE_SETTLE_MS : 0,
      )
      return lines
    }
    const quoted = act.quote ? lines.find((line) => line.id === act.quote) : undefined
    const words = quoted && wordsOf(quoted)
    if (act.quote && !words) return null
    await turn(
      words
        ? {
            extendedTextMessage: {
              contextInfo: { quotedMessage: { conversation: words }, stanzaId: act.quote },
              text: act.text,
            },
          }
        : { conversation: act.text },
    )
    return lines
  }
  let closed = false
  let last: Promise<unknown> = Promise.resolve()
  return {
    act: (act) => {
      if (closed) return Promise.resolve(null)
      const played = last.then(() => play(act))
      last = played.catch(() => {})
      return played
    },
    close: async () => {
      closed = true
      await last
      removeScratch(scratch)
    },
    lines,
  }
}
