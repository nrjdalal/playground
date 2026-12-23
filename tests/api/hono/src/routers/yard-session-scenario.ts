// Run by yard.test.ts as `bun -e` in api/hono, so the hosted build's env loads fresh: holds sockets open across several beats and prints one JSON line of which stayed open.
const BEAT_MS = 300
// the sockets' 30 s beat runs in test time and is counted; every other timer keeps its own
let beats = 0
const realInterval = globalThis.setInterval
globalThis.setInterval = ((run: () => void, ms?: number, ...rest: unknown[]) =>
  ms === 30_000
    ? realInterval(() => {
        beats++
        run()
      }, BEAT_MS)
    : realInterval(run, ms, ...(rest as []))) as never

const { default: shape } = await import(process.env.YARD_HOSTED!)
const server = Bun.serve(shape)
const pg = new Bun.SQL(process.env.POSTGRES_URL!, { max: 1 })

// the app's own client, on which each read of a beat is counted
const { db } = globalThis as unknown as { db: { select: (...args: unknown[]) => unknown } }
let reads = 0
const select = db.select.bind(db)
db.select = (...args) => {
  reads++
  return select(...args)
}

type Held = { closed: number | null; opened: boolean }
const held: Record<string, Held> = {}
for (const [name, token] of Object.entries(
  JSON.parse(process.env.TOKENS!) as Record<string, string>,
)) {
  const socket: Held = { closed: null, opened: false }
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/yard/socket?token=${token}`, {
    headers: { origin: process.env.HONO_WEB_URL! },
  } as never)
  await new Promise<void>((done) => {
    ws.addEventListener("open", () => {
      socket.opened = true
      done()
    })
    ws.addEventListener("close", () => {
      socket.closed = Date.now()
      done()
    })
  })
  held[name] = socket
}
const isOpen = () =>
  Object.fromEntries(Object.entries(held).map(([name, s]) => [name, s.opened && !s.closed]))
const out: Record<string, unknown> = { opened: isOpen() }

const from = { beats, reads }
await Bun.sleep(BEAT_MS * 4.5)
out.beats = beats - from.beats
out.reads = reads - from.reads
out.afterBeats = isOpen()

// no session can be read for several beats
await pg`alter table session rename to session_away`
await Bun.sleep(BEAT_MS * 3)
out.whileAway = isOpen()
await pg`alter table session_away rename to session`

const changedAt = Date.now()
await pg`delete from session where id = ${process.env.DELETED!}`
await pg`update session set expires_at = now() at time zone 'utc' - interval '1 second' where id = ${process.env.EXPIRED!}`
await Bun.sleep(BEAT_MS * 4)
out.afterChange = isOpen()
// one beat, and the time a loaded machine takes to read and close
out.withinOneBeat = Object.values(held)
  .filter((socket) => socket.closed)
  .every((socket) => socket.closed! - changedAt < BEAT_MS * 2)

// the web asks for a new token before it opens again, which a session that has ended does not get
const { sessionCookie } = await import(
  process.env.YARD_HOSTED!.replace("hosted.ts", "lib/sign-in.ts")
)
const { name, value } = await sessionCookie("di")
const auth = `http://127.0.0.1:${server.port}/api/auth`
const generate = async (cookie: string) =>
  (await fetch(`${auth}/one-time-token/generate`, { headers: { cookie } })).status
const signed = `${name}=${encodeURIComponent(value)}`
const first = await fetch(`${auth}/get-session`, { headers: { cookie: signed } })
const cookie = [signed, ...first.headers.getSetCookie().map((set) => set.split(";")[0])].join("; ")
const signedIn = await generate(cookie)
await pg`delete from session where user_id = 'di' and token = ${value.split(".")[0]}`
out.tokens = { gone: await generate(cookie), signedIn }

// the last socket gone, no beat is left
await pg`delete from session`
await Bun.sleep(BEAT_MS * 2)
const last = beats
await Bun.sleep(BEAT_MS * 3)
out.beatsWithNoSocket = beats - last

console.log(JSON.stringify(out))
process.exit(0)

export {}
