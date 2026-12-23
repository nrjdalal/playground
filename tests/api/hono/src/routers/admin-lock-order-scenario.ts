// Run by admin-lock-order.test.ts as `bun -e` in api/hono: races two admin set requests on the real router and prints one JSON line of what each answered.
export {}

const root = process.env.REPO_ROOT!
const { baseApp } = await import(`${root}/api/hono/src/lib/base-app.ts`)
const { createServer } = await import(`${root}/api/hono/src/lib/server.ts`)
const { sessionCookie } = await import(`${root}/api/hono/src/lib/sign-in.ts`)
const { v1Router } = await import(`${root}/api/hono/src/routers/v1.ts`)

const app = baseApp().basePath("/api").route("/v1", v1Router)
const server = Bun.serve({ ...createServer(app), hostname: "127.0.0.1", port: 0 })
const api = `http://127.0.0.1:${server.port}/api/v1`
const origin = process.env.HONO_WEB_URL!
const pg = new Bun.SQL(process.env.POSTGRES_URL!, { max: 4 })

const cookies = new Map<string, string>()
const add = (id: string, role: string) =>
  pg`insert into "user" (id, name, email, login, role) values (${id}, ${id}, ${`${id}@example.com`}, ${id}, ${role})`
const signIn = async (id: string, role: string) => {
  await add(id, role)
  const { name, value } = await sessionCookie(id)
  cookies.set(id, `${name}=${encodeURIComponent(value)}`)
  const first = await fetch(`${api}/session`, { headers: { cookie: cookies.get(id)!, origin } })
  const set = first.headers.getSetCookie().map((cookie) => cookie.split(";")[0]!)
  cookies.set(id, [cookies.get(id)!, ...set].join("; "))
}

type SetCall = { actor: string; path: "role" | "status"; ids: string[]; value: string | boolean }
// A set's answer as one line: the status, then what each account asked for got.
const send = async ({ actor, ids, path, value }: SetCall) => {
  const response = await fetch(`${api}/admin/users/${path}`, {
    body: JSON.stringify(path === "role" ? { ids, role: value } : { banned: value, ids }),
    headers: { "content-type": "application/json", cookie: cookies.get(actor)!, origin },
    method: "PATCH",
  })
  const body = (await response.json()) as { data?: { results: { ok: boolean; code?: string }[] } }
  const outcomes = body.data?.results.map((result) => (result.ok ? "ok" : result.code))
  return [response.status, outcomes?.join(",")].join(" ").trim()
}

// How many backends wait on a lock: a set is held once it is one of them, or has answered.
const waiting = async (count: number, answered: () => number) => {
  for (;;) {
    const [{ n }] =
      await pg`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
    if (n + answered() >= count) return
    await Bun.sleep(20)
  }
}

// Holds `lock` in a transaction of its own, starts each set once the one before it waits, runs `between` after the first, then lets go.
const race = async (
  lock: string,
  first: SetCall,
  second?: SetCall,
  between?: () => Promise<unknown>,
) => {
  let answered = 0
  const start = (set: SetCall) => send(set).finally(() => answered++)
  const sent: Promise<string>[] = []
  await pg.begin(async (holder) => {
    await holder.unsafe(lock)
    sent.push(start(first))
    await waiting(1, () => answered)
    if (!second) return
    await between?.()
    sent.push(start(second))
    await waiting(2, () => answered)
  })
  return Promise.all(sent)
}

// The first set has written its rows and waits to record them.
const RECORD = "lock table activity in share mode"

// Each case takes accounts of its own: x and y act and can be targets, t, u and o are acted on, o an owner, boss an admin.
const world = async (name: string, x = "owner") => {
  const [a, t, u, o, y, boss] = ["a-x", "b-t", "c-u", "d-o", "e-y", "f-boss"].map(
    (id) => `${name}-${id}`,
  ) as [string, string, string, string, string, string]
  await signIn(a, x)
  await signIn(y, "owner")
  await signIn(boss, "admin")
  await add(t, "user")
  await add(u, "user")
  await add(o, "owner")
  return { boss, o, t, u, x: a, y }
}
const role = (actor: string, ids: string[], value = "member"): SetCall => ({
  actor,
  ids,
  path: "role",
  value,
})
const ban = (actor: string, ids: string[]): SetCall => ({ actor, ids, path: "status", value: true })

const out: Record<string, unknown> = {}

let w = await world("roles")
out["two role sets"] = await race(RECORD, role(w.x, [w.t]), role(w.y, [w.t, w.o]))
w = await world("bans")
out["two ban sets"] = await race(RECORD, ban(w.x, [w.t]), ban(w.y, [w.t, w.o]))
w = await world("role-ban")
out["a role set, then a ban set"] = await race(RECORD, role(w.x, [w.t]), ban(w.y, [w.t, w.o]))
w = await world("ban-role")
out["a ban set, then a role set"] = await race(RECORD, ban(w.x, [w.t]), role(w.y, [w.t, w.o]))
w = await world("acting", "admin")
out["an admin's set, then an owner's on that admin"] = await race(
  RECORD,
  role(w.x, [w.t]),
  role(w.y, [w.t, w.x, w.o]),
)
w = await world("owners")
out["two owners setting each other"] = await race(RECORD, role(w.x, [w.y]), role(w.y, [w.x]))
w = await world("several")
out["two sets over several targets"] = await race(
  RECORD,
  role(w.x, [w.t, w.u]),
  role(w.y, [w.u, w.t, w.o]),
)
w = await world("promoted")
out["an account made an owner while a set waits"] = await race(
  `select id from "user" where id = '${w.t}' for update`,
  role(w.x, [w.t, w.u]),
  role(w.y, [w.u, w.o]),
  () => pg`update "user" set role = 'owner' where id = ${w.u}`,
)

w = await world("guards")
out["an admin's sets on an owner and on no account"] = [
  await send(role(w.boss, [w.o, "nobody"])),
  await send(ban(w.boss, [w.o, "nobody"])),
]

// An account changes while a set waits for that row: what the set answers, leaves on its targets and records.
const changed = async (
  name: string,
  path: SetCall["path"],
  who: "actor" | "target",
  change: string,
) => {
  const w = await world(name)
  const [actor, ids] = who === "actor" ? [w.x, [w.boss, w.t]] : [w.boss, [w.t, w.u]]
  const count = async () => (await pg`select count(*)::int as n from activity`)[0].n as number
  const before = await count()
  const [answer] = await race(
    `update "user" set ${change} where id = '${who === "actor" ? actor : w.t}'`,
    path === "role" ? role(actor, ids) : ban(actor, ids),
  )
  const rows = await Promise.all(
    ids.map(async (id) => {
      const [row] = await pg`select role, banned from "user" where id = ${id}`
      return path === "role" ? row.role : row.banned ? "banned" : "open"
    }),
  )
  return { answer, recorded: (await count()) - before, rows }
}
for (const path of ["role", "status"] as const) {
  out[`${path}: the actor drops to admin`] = await changed(
    `${path}-admin`,
    path,
    "actor",
    "role = 'admin'",
  )
  out[`${path}: the actor drops to member`] = await changed(
    `${path}-out`,
    path,
    "actor",
    "role = 'member'",
  )
  out[`${path}: a target becomes an owner`] = await changed(
    `${path}-up`,
    path,
    "target",
    "role = 'owner'",
  )
  out[`${path}: the actor is banned`] = await changed(
    `${path}-banned`,
    path,
    "actor",
    "banned = true",
  )
}

// Two owners act on each other with no other owner in the database.
const soleOwners = (x: string, y: string) =>
  pg`update "user" set role = 'user' where role = 'owner' and id not in (${x}, ${y})`
for (const [name, set] of [
  ["two sole owners demoting each other", (a: string, b: string) => role(a, [b], "admin")],
  ["two sole owners banning each other", (a: string, b: string) => ban(a, [b])],
] as const) {
  const w = await world(name.replaceAll(" ", "-"))
  await soleOwners(w.x, w.y)
  const answers = await race(RECORD, set(w.x, w.y), set(w.y, w.x))
  const [{ n }] =
    await pg`select count(*)::int as n from "user" where role = 'owner' and banned is not true`
  out[name] = { answers, ownersWhoCanSignIn: n }
}

// The one way left to an actor the sign-in count leaves out: a ban on them that has already run out.
w = await world("expired")
await soleOwners(w.x, w.y)
out["an actor's expired ban"] = await race(
  `update "user" set banned = true, ban_expires = now() - interval '1 day' where id = '${w.x}'`,
  ban(w.x, [w.y]),
)

// Postgres flushes a backend's counts within a second.
await Bun.sleep(1500)
const [{ n }] =
  await pg`select deadlocks::int as n from pg_stat_database where datname = current_database()`
out.deadlocks = n

console.log(JSON.stringify(out))
await server.stop(true)
await pg.close()
process.exit(0)
