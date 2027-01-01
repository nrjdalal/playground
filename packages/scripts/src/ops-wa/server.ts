import { chmodSync, existsSync } from "node:fs"
import { join } from "node:path"

import type { Kind, Out, Who } from "./bridge"
import type { Extra } from "./outbound"

// The one way into ops-wa: a unix socket in its own folder, mode 600, one JSON line each way ({body, alert?, delete?, edit?, file?, location?, quote?, source?, status?, to?, urgent?} in, `alert: true` an urgent alert to both numbers at once, `alert: "first"` one to the owner first with its source, `to: "alert"` a guest's reply, the rest a send's Extra (outbound.ts), `location` as [latitude, longitude], with a file, a location or a delete the body may be empty, or {alertSet} in, an owner's message id, or {react, id?, to?} in, a reaction, or {photo} in, a file's absolute path, or {settingSet: {id, key, value}} in, or {settingPropose: {key, value}} in, a session's proposal, or {settingPropose: {key, reset: true}} in, its proposed reset, or {ownerRun: {step, on?}} in, a session's ask for a listed step, {sent, ids?, note?} or {refusal} out, `ids` the sent messages' ids, the note saying who an alert missed); it listens on no port.
export const socketPath = (data: string) => join(data, "whatsapp", "wa.sock")

type Reply = { ids?: string[]; note?: string; refusal?: string; sent?: true }

type Photo = (path: string) => Promise<string>

// wa groups, wa group and wa group-send: the list, the question to the owner on the group those digits name, and the post of a sent draft by its card's id.
export type Groups = {
  ask: (digits: string) => Promise<string>
  list: () => Promise<string>
  send: (card: string) => Promise<Out>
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
          group?: { ask?: unknown; list?: unknown; send?: unknown }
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
        const { group } = asked
        if (groups && group) {
          const said =
            group.list === true
              ? groups.list().then((note): Reply => ({ note }))
              : typeof group.ask === "string"
                ? groups.ask(group.ask).then((note): Reply => ({ note }))
                : typeof group.send === "string"
                  ? groups.send(group.send).then(({ ids, said }): Reply => ({ ids, note: said }))
                  : Promise.reject(new Error("a group verb ops-wa does not know"))
          return void said.then(answer, (error: Error) => answer({ refusal: error.message }))
        }
        if (photo && typeof asked.photo === "string" && asked.photo)
          return void photo(asked.photo).then(
            () => answer({ sent: true }),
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

// wa groups', wa group's and wa group-send's side: the verb to ops-wa, and its answer.
export const requestGroup = (
  path: string,
  group: { ask: string } | { list: true } | { send: string },
) => ask(path, { group }, ASK_MS)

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
