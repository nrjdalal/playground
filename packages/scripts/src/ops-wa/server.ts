import { chmodSync, existsSync } from "node:fs"
import { join } from "node:path"

import type { GroupExtra, Kind, Out, Who } from "./bridge"
import type { Extra } from "./outbound"

// The one way into ops-wa: a unix socket in its own folder, mode 600, one JSON line each way ({body, alert?, delete?, edit?, file?, location?, quote?, source?, status?, to?, urgent?} in, `alert: true` an urgent alert to both numbers at once, `alert: "first"` one to the owner first with its source, `to: "alert"` a guest's reply, the rest a send's Extra (outbound.ts), `location` as [latitude, longitude], with a file, a location or a delete the body may be empty, or {alertSet} in, an owner's message id, or {react, id?, to?} in, a reaction, or {photo} in, a file's absolute path, or {groupPhoto} or {groupText} in, a picture's path or a text for a shared group (shared-group.ts), with a short name as {name, value}, or {groupSend: {file?, name?, quote?, text}} in, a text with the message it quotes or a file with its caption, or {groupDelete: {id, name?}} or {groupEdit: {id, name?, text}} in, one of our own posts there taken away or given new words, or {groups: true} in, the list of them, or {settingSet: {id, key, value}} in, or {settingPropose: {key, value}} in, a session's proposal, or {settingPropose: {key, reset: true}} in, its proposed reset, or {ownerRun: {step, on?}} in, a session's ask for a listed step, {sent, ids?, note?} or {refusal} out, `ids` the sent messages' ids, the note saying who an alert missed); it listens on no port.
export const socketPath = (data: string) => join(data, "whatsapp", "wa.sock")

type Reply = { ids?: string[]; note?: string; refusal?: string; sent?: true }

type Photo = (path: string) => Promise<string>

// wa send --group's and wa photo --group's side: a text, with a quote or a file beside it, a picture by its path, and a delete or an edit of our own post by its id, for a group ops-wa shares with the owner, by its short name, and wa groups' list. Each has a key of its own, and a name makes its value an object, so an ops-wa that does not know it yet refuses it, and never takes it for the owner's text, its own photo or the only group.
type Groups = {
  delete: (id: string, name?: string) => Promise<string>
  edit: (id: string, text: string, name?: string) => Promise<string>
  list: () => Promise<string>
  photo: (path: string, name?: string) => Promise<string>
  text: (text: string, name?: string, extra?: GroupExtra) => Promise<Out>
}
type ForGroup = string | { name: string; value: string }
const forGroup = (asked: unknown) => {
  const { name, value } = (typeof asked === "string" ? { value: asked } : (asked ?? {})) as {
    name?: unknown
    value?: unknown
  }
  const named = typeof asked === "string" || (typeof name === "string" && name !== "")
  return named && typeof value === "string" && value.trim()
    ? { name: name as string | undefined, value }
    : undefined
}

// a post with a quote or a file, under a key of its own too, so an ops-wa that does not know it posts no text without them
type GroupSend = GroupExtra & { name?: string; text: string }

// our own post a delete or an edit names, by its id and its group's short name; undefined for one that does not read
type OnPost = { id: string; name?: string }
const onPost = (asked: unknown) => {
  const { id, name } = (asked ?? {}) as Record<keyof OnPost, unknown>
  const word = (v: unknown) => typeof v === "string" && v !== ""
  return word(id) && (name === undefined || word(name))
    ? (asked as OnPost & { text?: unknown })
    : undefined
}

type React = (emoji: string, on: { id?: string; who?: Who }) => Promise<string>

export function serve(
  path: string,
  send: (
    body: string,
    kind: Kind,
    source: string | undefined,
    extra: Extra,
  ) => Promise<string | Out>,
  alertSet?: (id: string) => Promise<string>,
  react?: React,
  settingSet?: (id: string, key: string, value: string) => Promise<string>,
  settingPropose?: (key: string, value?: string) => Promise<string>,
  photo?: Photo,
  ownerRun?: (step: string, on?: string) => Promise<string>,
  groups?: Groups,
) {
  const server = Bun.listen<{ done: boolean; text: string }>({
    socket: {
      data: (socket, chunk) => {
        // one request per connection: bytes after its line never send again
        if (socket.data.done) return
        socket.data.text += chunk.toString()
        if (!socket.data.text.includes("\n")) return
        socket.data.done = true
        const answer = (reply: Reply) => {
          socket.write(`${JSON.stringify(reply)}\n`)
          socket.end()
        }
        let asked: {
          alert?: unknown
          alertSet?: unknown
          body?: unknown
          delete?: unknown
          edit?: unknown
          file?: unknown
          groupDelete?: unknown
          groupEdit?: unknown
          groupPhoto?: unknown
          groupSend?: unknown
          groupText?: unknown
          groups?: unknown
          id?: unknown
          location?: unknown
          ownerRun?: { on?: unknown; step?: unknown }
          quote?: unknown
          photo?: unknown
          react?: unknown
          settingPropose?: { key?: unknown; reset?: unknown; value?: unknown }
          settingSet?: { id?: unknown; key?: unknown; value?: unknown }
          source?: unknown
          status?: unknown
          to?: unknown
          urgent?: unknown
        } = {}
        try {
          asked = JSON.parse(socket.data.text) as typeof asked
        } catch {}
        if (alertSet && typeof asked.alertSet === "string" && asked.alertSet)
          return void alertSet(asked.alertSet).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const set = asked.settingSet
        if (
          settingSet &&
          typeof set?.id === "string" &&
          set.id &&
          typeof set.key === "string" &&
          set.key &&
          typeof set.value === "string"
        )
          return void settingSet(set.id, set.key, set.value).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const proposed = asked.settingPropose
        if (
          settingPropose &&
          typeof proposed?.key === "string" &&
          proposed.key &&
          (proposed.reset === true
            ? proposed.value === undefined
            : typeof proposed.value === "string")
        )
          return void settingPropose(proposed.key, proposed.value as string | undefined).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const step = asked.ownerRun
        if (
          ownerRun &&
          typeof step?.step === "string" &&
          (step.on === undefined || typeof step.on === "string")
        )
          return void ownerRun(step.step, step.on).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        if (photo && typeof asked.photo === "string" && asked.photo)
          return void photo(asked.photo).then(
            () => answer({ sent: true }),
            (error: Error) => answer({ refusal: error.message }),
          )
        if (groups && asked.groups === true)
          return void groups.list().then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const gone = onPost(asked.groupDelete)
        if (groups && gone)
          return void groups.delete(gone.id, gone.name).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const edited = onPost(asked.groupEdit)
        if (groups && edited && typeof edited.text === "string" && edited.text.trim())
          return void groups.edit(edited.id, edited.text, edited.name).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const picture = forGroup(asked.groupPhoto)
        if (groups && picture)
          return void groups.photo(picture.value, picture.name).then(
            (said) => answer({ note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const post = asked.groupSend as Record<keyof GroupSend, unknown> | undefined
        if (groups && post && typeof post === "object") {
          const { file, name, quote, text } = post
          const given = [file, name, quote].filter((v) => v !== undefined)
          if (
            (file === undefined && quote === undefined) ||
            !given.every((v) => v && typeof v === "string") ||
            typeof text !== "string"
          )
            return answer({ refusal: "an empty body" })
          const extra = { file, quote } as GroupExtra
          return void groups.text(text, name as string | undefined, extra).then(
            ({ ids, said }) => answer({ ids, note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        }
        const words = forGroup(asked.groupText)
        if (groups && words)
          return void groups.text(words.value, words.name).then(
            ({ ids, said }) => answer({ ids, note: said }),
            (error: Error) => answer({ refusal: error.message }),
          )
        if (react && typeof asked.react === "string" && asked.react)
          return void react(asked.react, {
            id: typeof asked.id === "string" ? asked.id : undefined,
            who: asked.to === "alert" ? "alert" : "owner",
          }).then(
            () => answer({ sent: true }),
            (error: Error) => answer({ refusal: error.message }),
          )
        const { body } = asked
        const word = (v: unknown) => (typeof v === "string" && v ? v : undefined)
        const [lat, lon] = Array.isArray(asked.location) ? asked.location : []
        const extra: Extra = Object.fromEntries(
          Object.entries({
            delete: word(asked.delete),
            edit: word(asked.edit),
            file: word(asked.file),
            location: typeof lat === "number" && typeof lon === "number" ? { lat, lon } : undefined,
            quote: word(asked.quote),
            status: asked.status === true ? true : undefined,
            urgent: asked.urgent === true ? true : undefined,
          }).filter(([, v]) => v !== undefined),
        )
        if (
          typeof body !== "string" ||
          (!body.trim() && !extra.file && !extra.location && !extra.delete)
        )
          return answer({ refusal: "an empty body" })
        const kind =
          asked.alert === true
            ? "alert"
            : asked.alert === "first"
              ? "first"
              : asked.to === "alert"
                ? "guest"
                : "reply"
        const source = typeof asked.source === "string" && asked.source ? asked.source : undefined
        send(body, kind, kind === "first" ? source : undefined, extra).then(
          (out) => {
            const { ids, said } = typeof out === "string" ? { ids: [], said: out } : out
            answer({
              ...(ids.length > 0 && { ids }),
              ...(said !== "sent" && { note: said }),
              sent: true,
            })
          },
          (error: Error) => answer({ refusal: error.message }),
        )
      },
      open: (socket) => {
        socket.data = { done: false, text: "" }
      },
    },
    unix: path,
  })
  chmodSync(path, 0o600)
  return server
}

// wa send's and wa alert's side: the body to ops-wa and its one-line answer, or why ops-wa did not answer.
export const request = (
  path: string,
  body: string,
  kind: Exclude<Kind, "escalate"> = "reply",
  timeoutMs = 600_000,
  source?: string,
  extra: Extra = {},
) =>
  ask(
    path,
    {
      ...(kind === "alert"
        ? { alert: true, body }
        : kind === "first"
          ? { alert: "first", body, ...(source && { source }) }
          : kind === "guest"
            ? { body, to: "alert" }
            : { body }),
      ...extra,
      ...(extra.location && { location: [extra.location.lat, extra.location.lon] }),
    },
    timeoutMs,
  )

// wa react's side: a reaction on the latest message of who's, or on the one its id names.
export const reactRequest = (path: string, emoji: string, on: { id?: string; who?: Who }) =>
  ask(
    path,
    { react: emoji, ...(on.id && { id: on.id }), ...(on.who === "alert" && { to: "alert" }) },
    600_000,
  )

// wa photo's side: the photo's path to ops-wa, which sets its own number's photo, and its answer.
export const photoRequest = (path: string, file: string) => ask(path, { photo: file }, 600_000)

// wa send --group's, wa photo --group's and wa groups' side.
export const requestGroup = (
  path: string,
  asked:
    | { groupDelete: OnPost }
    | { groupEdit: OnPost & { text: string } }
    | { groupPhoto: ForGroup }
    | { groupSend: GroupSend }
    | { groupText: ForGroup }
    | { groups: true },
) => ask(path, asked, 600_000)

// wa alert-set's side: the owner's message id to ops-wa, and its answer.
export const requestAlertSet = (path: string, id: string) => ask(path, { alertSet: id }, 60_000)

// How long an ask that ends in a question to the owner waits for its answer: the question goes behind every send before it, each at its typing time.
const ASK_MS = 600_000

// settings set --from-owner-msg's side: the owner's message id, the key and the value as typed, to ops-wa, and its answer.
export const requestSettingSet = (path: string, id: string, key: string, value: string) =>
  ask(path, { settingSet: { id, key, value } }, ASK_MS)

// settings set and reset --propose's side: a session's key and value, or its key alone to reset it, to ops-wa, which asks the owner, and its answer.
export const requestSettingPropose = (path: string, key: string, value?: string) =>
  ask(path, { settingPropose: value === undefined ? { key, reset: true } : { key, value } }, ASK_MS)

// owner-run's side: a listed step and the peer it names, to ops-wa, which checks both, asks the owner and runs it on their yes, and its answer.
export const requestOwnerRun = (path: string, step: string, on?: string) =>
  ask(path, { ownerRun: { on, step } }, ASK_MS)

async function ask(path: string, line: object, timeoutMs: number): Promise<Reply> {
  if (!existsSync(path)) return { refusal: "ops-wa is not running: its job is off or stopped" }
  const answered = Promise.withResolvers<Reply>()
  const resolve = (reply: Reply) => {
    clearTimeout(timer)
    answered.resolve(reply)
  }
  let text = ""
  const timer = setTimeout(
    () => resolve({ refusal: `ops-wa did not answer in ${timeoutMs / 1000} s` }),
    timeoutMs,
  )
  await Bun.connect({
    socket: {
      close: () => {
        try {
          resolve(JSON.parse(text) as Reply)
        } catch {
          resolve({ refusal: "ops-wa closed the socket without an answer" })
        }
      },
      data: (_, chunk) => {
        text += chunk.toString()
      },
      error: () => resolve({ refusal: "ops-wa's socket did not answer" }),
      open: (socket) => {
        socket.write(`${JSON.stringify(line)}\n`)
      },
    },
    unix: path,
  }).catch(() => resolve({ refusal: "ops-wa is not running: its socket refuses the connect" }))
  return answered.promise
}
