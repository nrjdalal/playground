// Run by tunnel-app.test.ts as `bun -e` in api/hono, so the API's env loads fresh with or without a tunnel: makes the owner by the passwordless route, then prints one JSON line of what each request answered.
const { default: shape } = await import(process.env.LOCAL_APP!)
const server = Bun.serve(shape)
const api = `http://127.0.0.1:${server.port}`
const tunnel = "https://spark.playground.localhost"
const local = "http://127.0.0.1:3000"

const post = (path: string, headers: Record<string, string>, body?: BodyInit) =>
  fetch(`${api}${path}`, { body, headers, method: "POST", redirect: "manual" })
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .join("; ")
const write = async (origin: string, cookie?: string) =>
  (
    await post(
      "/api/v1/inbox/read",
      { "content-type": "application/json", origin, ...(cookie && { cookie }) },
      JSON.stringify({ ids: ["i1"] }),
    )
  ).status

const out: Record<string, unknown> = {}
const agent = await post("/api/agents/sign-in-as", { origin: local })
out.agent = agent.status

if (process.env.PLAYGROUND_TUNNEL_HOST) {
  const { mintLink } = await import("@/lib/tunnel-link")
  const { dataDir } = await import("@/lib/sessions/paths")
  out.passwordless = (await post("/api/v1/onboard/sign-in", { origin: local })).status
  const link = (token: string) =>
    post("/api/v1/tunnel/sign-in", { origin: tunnel }, new URLSearchParams({ token }))
  out.noLink = (await link("")).status
  const token = mintLink(dataDir())
  const signed = await link(token)
  out.link = signed.status
  out.linkAgain = (await link(token)).status
  const cookie = cookieOf(signed)
  out.write = await write(tunnel, cookie)
  out.noCookie = await write(tunnel)
  out.otherOrigin = await write("https://evil.localhost", cookie)
} else {
  out.passwordless = (await post("/api/v1/onboard/sign-in", { origin: local })).status
  out.linkRoute = (await post("/api/v1/tunnel/send-link", { origin: local })).status
  out.tunnelOrigin = await write(tunnel)
}
console.log(JSON.stringify(out))
process.exit(0)

export {}
