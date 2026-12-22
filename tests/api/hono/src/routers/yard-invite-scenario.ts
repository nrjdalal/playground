// Run by yard.test.ts as `bun -e` in api/hono, so the hosted build's env loads fresh: serves the hosted app and prints one JSON line of what each caller learns of the pending invite requests, and what a token may do to one.
const { default: shape } = await import(process.env.YARD_HOSTED!)
const { sessionCookie } = await import("@/lib/sign-in")
const server = Bun.serve(shape)
const api = `http://127.0.0.1:${server.port}/api/v1/yard`
const origin = process.env.HONO_WEB_URL!
const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` })
const { name, value } = await sessionCookie(process.env.OWNER_ID!)
const browser = { cookie: `${name}=${value}`, origin }
const token = bearer(process.env.OWNER_TOKEN!)
const me = async (headers: Record<string, string>) =>
  (await (await fetch(`${api}/me`, { headers })).json()).data
const status = async (path: string, headers: Record<string, string>, body?: unknown) =>
  (
    await fetch(
      `${api}${path}`,
      body === undefined
        ? { headers }
        : {
            body: JSON.stringify(body),
            headers: { ...headers, "content-type": "application/json" },
            method: "POST",
          },
    )
  ).status
const [first, second] = process.env.PENDING!.split(",")

const out: Record<string, unknown> = {}
out.token = await me(token)
out.readOnlyToken = await me(bearer(process.env.OWNER_READ_ONLY!))
out.browser = await me(browser)
out.member = await me(bearer(process.env.MEMBER_TOKEN!))
out.bot = await status("/me", bearer(process.env.BOT_TOKEN!))
// every kind of token on every invite route: one status each when all are refused alike
const secrets = ["BOT_TOKEN", "MEMBER_TOKEN", "OWNER_READ_ONLY", "OWNER_TOKEN"]
const refused = await Promise.all(
  secrets.flatMap((key) => {
    const headers = bearer(process.env[key]!)
    return [
      status(`/invites/${first}/approve`, headers, {}),
      status(`/invites/${first}/deny`, headers, {}),
      status("/invites", headers),
      status("/invites", headers, {}),
      status("/invites/request", headers, { forLogin: "someone" }),
    ]
  }),
)
out.tokensOnInvites = { calls: refused.length, statuses: [...new Set(refused)] }
out.stillPending = (await me(token)).pendingInvites
out.answered = [
  await status(`/invites/${first}/approve`, browser, {}),
  await status(`/invites/${second}/deny`, browser, {}),
]
out.afterAnswers = (await me(token)).pendingInvites
console.log(JSON.stringify(out))
process.exit(0)

export {}
