// Run by tunnel-app.test.ts as `bun -e` in api/hono, so the API's env loads fresh with or without a tunnel: makes the owner by the passwordless route, then prints one JSON line of what each request answered, a banned user on each way in included.
const { default: shape } = await import(process.env.LOCAL_APP!)
const server = Bun.serve(shape)
const api = `http://127.0.0.1:${server.port}`
const tunnel = "http://spark.playground.localhost:13000"
const local = process.env.HONO_TRUSTED_ORIGINS!

const post = (path: string, headers: Record<string, string>, body?: BodyInit) =>
  fetch(`${api}${path}`, { body, headers, method: "POST", redirect: "manual" })
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .join("; ")
// each cookie a response sets, by its name and its attributes A to Z, its value and lifetime left out
const setBy = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => {
      const [pair, ...attributes] = c.split("; ")
      return [
        pair!.split("=")[0],
        ...attributes.filter((each) => !each.startsWith("Max-Age")).sort(),
      ].join("; ")
    })
    .sort()
const write = async (origin: string, cookie?: string) =>
  (
    await post(
      "/api/v1/inbox/read",
      { "content-type": "application/json", origin, ...(cookie && { cookie }) },
      JSON.stringify({ ids: ["i1"] }),
    )
  ).status
// the web's server render reads the session at the API's own address, with the browser's cookies and the page's host as the forwarded one
const session = (cookie: string, page?: string) =>
  fetch(`${api}/api/auth/get-session`, {
    headers: {
      cookie,
      host: new URL(process.env.HONO_APP_URL!).host,
      ...(page && { "x-forwarded-host": new URL(page).host }),
    },
  })
const signedIn = async (cookie: string, page?: string) =>
  ((await (await session(cookie, page)).json()) as { user?: { id: string } } | null)?.user?.id ??
  null
const socket = (origin: string, cookie: string) =>
  new Promise<string>((done) => {
    const ws = new WebSocket(`${api.replace("http", "ws")}/api/v1/ws`, {
      headers: { cookie, origin },
    } as unknown as string[])
    ws.onopen = () => (done("open"), ws.close())
    ws.onerror = () => done("refused")
    ws.onclose = () => done("refused")
  })
const signOut = (origin: string, cookie: string) =>
  post("/api/auth/sign-out", { "content-type": "application/json", cookie, origin }, "{}")
const tokens = (response: Response) => setBy(response).filter((c) => c.includes("session_token"))

// the allow-origin a browser's read and its preflight get
const allowed = async (origin: string) => [
  (await fetch(`${api}/api/health`, { headers: { origin } })).headers.get(
    "access-control-allow-origin",
  ),
  (
    await fetch(`${api}/api/v1/ws`, {
      headers: { "access-control-request-method": "POST", origin },
      method: "OPTIONS",
    })
  ).headers.get("access-control-allow-origin"),
]

const { SQL } = await import("bun")
const sql = new SQL(process.env.POSTGRES_URL!, { max: 1 })
const sessions = async () => (await sql`select count(*)::int as n from "session"`)[0].n
const banned = async (signIn: () => Promise<Response>) => {
  const before = await sessions()
  await sql`update "user" set banned = true`
  const response = await signIn()
  await sql`update "user" set banned = false`
  const { error } = (await response.json().catch(() => ({}))) as { error?: { code: string } }
  return {
    code: error?.code,
    cookies: tokens(response),
    sessions: (await sessions()) - before,
    status: response.status,
  }
}

const out: Record<string, unknown> = { bound: shape.hostname }
out.allowed = await allowed(tunnel)
if (!process.env.PLAYGROUND_TUNNEL_HOST) {
  const refused = [
    await post("/api/agents/sign-in-as", {}),
    await post("/api/agents/sign-in-as", { origin: "https://elsewhere.example" }),
  ]
  out.agentRefused = await Promise.all(
    refused.map(async (r) => [
      r.status,
      ((await r.json()) as { error: { code: string } }).error.code,
    ]),
  )
  out.agentAccounts = (
    await sql`select count(*)::int as n from "user" where email = 'agent@local.host'`
  )[0].n
}
out.agent = (await post("/api/agents/sign-in-as", { origin: local })).status

if (process.env.PLAYGROUND_TUNNEL_HOST) {
  const { mintLink } = await import("@/lib/tunnel-link")
  const { dataDir } = await import("@/lib/sessions/paths")
  out.agentFar = (await post("/api/agents/sign-in-as", { origin: tunnel })).status
  out.passwordless = (await post("/api/v1/onboard/sign-in", { origin: local })).status
  out.passwordlessFar = (await post("/api/v1/onboard/sign-in", { origin: tunnel })).status
  // a tunnel cookie of no worth picks the tunnel's own auth, which offers no other way in
  const forged = "tunnel.session_token=made-up.signature"
  out.otherWaysIn = await Promise.all(
    [
      ["/api/auth/sign-in/email", { email: "owner@example.com", password: "made-up-password" }],
      [
        "/api/auth/sign-up/email",
        { email: "owner@example.com", name: "A", password: "made-up-password" },
      ],
      ["/api/auth/sign-in/social", { provider: "github" }],
    ].map(async ([path, body]) => {
      const response = await post(
        path as string,
        { "content-type": "application/json", cookie: forged, origin: tunnel },
        JSON.stringify(body),
      )
      return response.ok || response.headers.getSetCookie().length > 0
    }),
  )
  const link = (token: string, origin = tunnel) =>
    post("/api/v1/tunnel/sign-in", { origin }, new URLSearchParams({ token }))
  out.noLink = (await link("")).status
  const token = mintLink(dataDir())
  const signed = await link(token)
  out.link = signed.status
  out.linkAgain = (await link(token)).status
  out.cookies = setBy(signed)
  const cookie = cookieOf(signed)
  out.write = await write(tunnel, cookie)
  out.session = await signedIn(cookie)
  out.sessionCookies = setBy(await session(cookie))
  out.socket = await socket(tunnel, cookie)
  out.noCookie = await write(tunnel)
  // a far browser can also hold a Secure cookie of a stack of its own, under this one's name, on the shared parent
  const own = process.env.KEPT_COOKIE!
  out.besideAnother = await write(tunnel, `${own.split("=")[0]}=another.stack; ${cookie}`)
  out.forged = await write(tunnel, forged)
  const others = [
    "https://spark.playground.localhost",
    "http://spark.playground.localhost",
    "http://spark.playground.localhost:13001",
    "https://spark.playground.localhost:13000",
    "http://evil-spark.playground.localhost:13000",
    "http://spark.playground.localhost.example:13000",
    "https://evil.localhost",
  ]
  out.otherOrigins = await Promise.all(others.map((origin) => write(origin, cookie)))
  out.otherAllowed = (await Promise.all(others.map(allowed))).flat().filter(Boolean)
  out.otherSockets = await Promise.all(others.map((origin) => socket(origin, cookie)))
  // the Dashboard's own machine: a session from before the tunnel holds, and a link signs in there
  out.keptSession = await signedIn(own)
  out.keptWrite = await write(local, own)
  const here = await link(mintLink(dataDir()), local)
  out.ownLink = here.status
  out.ownCookies = setBy(here)
  out.ownWrite = await write(local, cookieOf(here))
  out.signOut = tokens(await signOut(tunnel, cookie))
  out.afterSignOut = await write(tunnel, cookie)
  const again = cookieOf(await link(mintLink(dataDir())))
  const rewrite = async (cookie: string, page: string) =>
    (
      await fetch(`${api}/api/v1/agents`, {
        headers: { cookie, "x-forwarded-host": new URL(page).host },
      })
    ).status
  // Chrome sends the https address's cookie to the tunnel's too, whose session goes on there
  out.otherCookie = await write(tunnel, own)
  out.otherCookieSocket = await socket(tunnel, own)
  // a picture's request names no Origin, only the address it asks
  out.otherCookieHost = (
    await fetch(`${api}/api/v1/agents`, {
      headers: { cookie: own, host: "api.spark.playground.localhost:14000" },
    })
  ).status
  // the web's own /api rewrite and its server render call the API by its own name, and forward the page's
  out.otherCookieRender = await signedIn(own, tunnel)
  out.renders = await Promise.all([signedIn(again, tunnel), signedIn(own, local)])
  out.otherCookieRewrite = await rewrite(own, tunnel)
  out.rewrites = await Promise.all([rewrite(again, tunnel), rewrite(own, local)])
  out.otherCookieHere = await write(local, own)
  out.ownStillIn = await write(local, cookieOf(here))
  out.ownSignOut = tokens(await signOut(local, cookieOf(here)))
  out.afterOwnSignOut = await write(local, cookieOf(here))
  out.bannedLink = await banned(() => link(mintLink(dataDir())))
  out.bannedOwnLink = await banned(() => link(mintLink(dataDir()), local))
} else {
  const signed = await post("/api/v1/onboard/sign-in", { origin: local })
  out.passwordless = signed.status
  out.cookies = setBy(signed)
  out.kept = cookieOf(signed)
  out.write = await write(local, cookieOf(signed))
  out.linkRoute = (await post("/api/v1/tunnel/send-link", { origin: local })).status
  out.tunnelOrigin = await write(tunnel, cookieOf(signed))
  // the same signed value and live session, under the tunnel's cookie name
  const renamed = `tunnel.session_token=${cookieOf(signed).split("=").slice(1).join("=")}`
  out.tunnelCookie = await write(local, renamed)
  out.tunnelSession = await signedIn(renamed)
  out.bannedAgent = await banned(() => post("/api/agents/sign-in-as", { origin: local }))
  out.bannedPasswordless = await banned(() => post("/api/v1/onboard/sign-in", { origin: local }))
}
console.log(JSON.stringify(out))
process.exit(0)

export {}
