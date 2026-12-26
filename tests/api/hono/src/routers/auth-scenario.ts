// Run by auth.test.ts as `bun -e` in api/hono, on the hosted build, so its env loads fresh: serves the auth router and prints one JSON line of what each call answered.
const root = process.env.REPO_ROOT!
const { baseApp } = await import(`${root}/api/hono/src/lib/base-app.ts`)
const { createServer } = await import(`${root}/api/hono/src/lib/server.ts`)
const { sessionCookie } = await import(`${root}/api/hono/src/lib/sign-in.ts`)
const { authRouter } = await import(`${root}/api/hono/src/routers/auth.ts`)

const app = baseApp().basePath("/api").route("/auth", authRouter)
const server = Bun.serve({ ...createServer(app), hostname: "127.0.0.1", port: 0 })
const origin = process.env.HONO_WEB_URL!
const pg = new Bun.SQL(process.env.POSTGRES_URL!, { max: 1 })

type Jar = Map<string, string>
// keeps the cookies an answer sets and drops the ones it clears, as a browser does
const ask = async (jar: Jar, call: string, body?: object) => {
  const [method, path] = call.split(" ") as [string, string]
  const response = await fetch(`http://127.0.0.1:${server.port}/api/auth${path}`, {
    ...(method === "POST" && { body: JSON.stringify(body ?? {}) }),
    headers: {
      "content-type": "application/json",
      ...(jar.size && {
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
        origin,
      }),
    },
    method,
  })
  for (const line of response.headers.getSetCookie()) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!
    if (/max-age=0/i.test(line)) jar.delete(name!)
    else jar.set(name!, value!)
  }
  return response
}

let people = 0
const signIn = async (image: string | null = null) => {
  const id = `person-${++people}`
  await pg`insert into "user" (id, name, email, image) values (${id}, ${id}, ${`${id}@example.com`}, ${image})`
  const { name, value } = await sessionCookie(id)
  const jar: Jar = new Map([[name, encodeURIComponent(value)]])
  await ask(jar, "GET /get-session")
  return { id, jar }
}

const calls: Record<string, object | undefined> = {
  "GET /list-sessions": undefined,
  "GET /one-time-token/generate": undefined,
  "POST /link-social": { callbackURL: origin, provider: "github" },
  "POST /organization/create": { name: "Made up", slug: "made-up" },
  "POST /organization/set-active": { organizationId: null },
  "POST /revoke-other-sessions": {},
  "POST /revoke-session": { token: "made-up" },
  "POST /revoke-sessions": {},
  "POST /update-user": { name: "Made up" },
}
const withRow: Record<string, number> = {}
const withoutRow: Record<string, number> = {}
for (const [call, body] of Object.entries(calls)) {
  withRow[call] = (await ask((await signIn()).jar, call, body)).status
  const { id, jar } = await signIn()
  await pg`delete from session where user_id = ${id}`
  withoutRow[call] = (await ask(jar, call, body)).status
}

const cached = await signIn()
await pg`update "user" set name = 'Renamed' where id = ${cached.id}`
const read = (await (await ask(cached.jar, "GET /get-session")).json()) as {
  user: { name: string }
} | null

// a picture this long makes Better Auth split the session's cookie into numbered pieces
const long = "a".repeat(3000)
const pictured = await signIn(long)
const cookies = () => [...pictured.jar.keys()].filter((name) => name.includes("session")).length
const pieces = cookies()
const images: (string | null)[] = []
for (const image of [null, long]) {
  await ask(pictured.jar, "POST /update-user", { image })
  const { user } = (await (await ask(pictured.jar, "GET /get-session")).json()) as {
    user: { image: string | null }
  }
  images.push(user.image)
}
await ask(pictured.jar, "POST /sign-out")
const gone = await signIn(long)
await pg`delete from session where user_id = ${gone.id}`
const longWithoutRow = (await ask(gone.jar, "POST /update-user", { name: "Made up" })).status

const social = { callbackURL: origin, provider: "github" }
console.log(
  JSON.stringify({
    images: images.map((image) => image?.length ?? null),
    leftAfterSignOut: cookies(),
    longWithoutRow,
    noCookie: {
      "GET /list-sessions": (await ask(new Map(), "GET /list-sessions")).status,
      "POST /sign-in/social": (await ask(new Map(), "POST /sign-in/social", social)).status,
    },
    pieces,
    read: read?.user.name === cached.id,
    withoutRow,
    withRow,
  }),
)
process.exit(0)

export {}
