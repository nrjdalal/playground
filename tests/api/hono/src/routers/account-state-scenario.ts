// Run by account-state.test.ts as `bun -e` in api/hono, so the database URL loads fresh: serves the real routers on Bun.serve and prints one JSON line of what each request answered.
const BEAT_MS = 300
// the live connection's 30 s beat and its 5 s retry run in test time; every other timer keeps its own
const realTimeout = globalThis.setTimeout
globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) =>
  realTimeout(run, ms === 30_000 ? BEAT_MS : ms === 5_000 ? 100 : ms, ...(rest as []))) as never

const root = process.env.REPO_ROOT!
const { baseApp } = await import(`${root}/api/hono/src/lib/base-app.ts`)
const { createServer } = await import(`${root}/api/hono/src/lib/server.ts`)
const { sessionCookie } = await import(`${root}/api/hono/src/lib/sign-in.ts`)
const { dashboardRouter } = await import(`${root}/api/hono/src/routers/dashboard.ts`)
const { v1Router } = await import(`${root}/api/hono/src/routers/v1.ts`)

const app = baseApp().basePath("/api").route("/v1", v1Router).route("/v1", dashboardRouter)
const server = Bun.serve({ ...createServer(app), hostname: "127.0.0.1", port: 0 })
const api = `http://127.0.0.1:${server.port}/api/v1`
const origin = process.env.HONO_WEB_URL!
const pg = new Bun.SQL(process.env.POSTGRES_URL!, { max: 1 })

const cookies = new Map<string, string>()
const ask = (id: string, path: string, method = "GET", body?: unknown) =>
  fetch(`${api}${path}`, {
    ...(body !== undefined && { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", cookie: cookies.get(id)!, origin },
    method,
  })
const status = async (...call: Parameters<typeof ask>) => (await ask(...call)).status

// Makes a user and signs them in, then asks once, so the browser holds every cookie the API sets.
const signIn = async (id: string, role: string) => {
  await pg`insert into "user" (id, name, email, login, role) values (${id}, ${id}, ${`${id}@example.com`}, ${id}, ${role})`
  const { name, value } = await sessionCookie(id)
  cookies.set(id, `${name}=${encodeURIComponent(value)}`)
  const first = await ask(id, "/session")
  const set = first.headers.getSetCookie().map((cookie) => cookie.split(";")[0]!)
  cookies.set(id, [cookies.get(id)!, ...set].join("; "))
}
const banRow = (id: string) => pg`update "user" set banned = true where id = ${id}`
const banRoute = (id: string) =>
  status("boss", "/admin/users/status", "PATCH", { banned: true, ids: [id] })

const READ = "/threads"
const WRITE = "/managers/order"
const answers = async (id: string) => ({
  read: await status(id, READ),
  session: await status(id, "/session"),
  user: await status(id, "/user"),
  write: await status(id, WRITE, "DELETE"),
})

const out: Record<string, unknown> = {}
await signIn("boss", "owner")

const normal: Record<string, unknown> = {}
for (const role of ["admin", "member", "owner", "user"]) {
  await signIn(`normal-${role}`, role)
  const own = await (await ask(`normal-${role}`, "/user")).json()
  normal[role] = { ...(await answers(`normal-${role}`)), id: own.data.id }
}
out.normal = normal

await signIn("by-route", "owner")
out.changedByRoute = await banRoute("by-route")
out.byRoute = await answers("by-route")

await signIn("by-row", "owner")
await banRow("by-row")
out.byRow = await answers("by-row")

const walked: Record<string, number> = {}
for (const route of v1Router.routes as { method: string; path: string }[]) {
  if (route.method === "ALL") continue
  const body = route.method === "GET" ? undefined : {}
  walked[`${route.method} ${route.path}`] = await status(
    "by-row",
    route.path.replace(/:\w+/g, "x"),
    route.method,
    body,
  )
}
out.walked = walked

type Live = { closed: number | null; frames: number; opened: boolean }
const open = async (id: string) => {
  const live: Live = { closed: null, frames: 0, opened: false }
  const socket = new WebSocket(`${api.replace("http", "ws")}/ws`, {
    headers: { cookie: cookies.get(id)!, origin },
  } as never)
  socket.addEventListener("message", () => live.frames++)
  await new Promise<void>((done) => {
    socket.addEventListener("open", () => {
      live.opened = true
      done()
    })
    socket.addEventListener("close", () => {
      live.closed = Date.now()
      done()
    })
  })
  return live
}
const lives: Record<string, Live> = {}
for (const id of ["live-ban", "live-demotion", "live-ended", "live-normal"]) {
  await signIn(id, "owner")
  lives[id] = await open(id)
}
const isOpen = () => Object.fromEntries(Object.entries(lives).map(([id, l]) => [id, !l.closed]))
out.opened = isOpen()

// no session can be read for several beats
await pg`alter table session rename to session_away`
await Bun.sleep(BEAT_MS * 4)
out.whileAway = isOpen()
await pg`alter table session_away rename to session`

const changedAt = Date.now()
await banRow("live-ban")
await pg`update "user" set role = 'admin' where id = 'live-demotion'`
await pg`delete from session where user_id = 'live-ended'`
await Bun.sleep(BEAT_MS * 4)
out.afterChange = isOpen()
// one beat, and the time a loaded machine takes to read and close
out.withinOneBeat = Object.values(lives)
  .filter((live) => live.closed)
  .every((live) => live.closed! - changedAt < BEAT_MS * 2)
out.normalFrames = lives["live-normal"]!.frames > 0
out.reopened = (await open("live-ban")).opened

console.log(JSON.stringify(out))
process.exit(0)

export {}
