// Run by tunnel-app.test.ts as `bun -e` in api/hono, with a tunnel's name set and an owner in the database: asks every route of the local API's own table with no session, from the tunnel's origin, and prints one JSON line of the routes it has and what each answered. A route in UNASKED is listed, never asked. A handler for all methods that takes next reads as a middleware, so one on a path that no other route answers is asked too.
const { inspectRoutes } = await import("hono/dev")
const { default: shape } = await import(process.env.LOCAL_APP!)
const { app } = await import("@/local")
const server = Bun.serve(shape)
const unasked = new Set<string>(JSON.parse(process.env.UNASKED!))

const answers: Record<string, number | null> = {}
const routes = inspectRoutes(app)
const answered = new Set(routes.filter((route) => !route.isMiddleware).map(({ path }) => path))
for (const { isMiddleware, method, path } of routes) {
  const route = `${method} ${path}`
  const guard = method === "ALL" && isMiddleware && (path.endsWith("*") || answered.has(path))
  if (guard || route in answers) continue
  if (unasked.has(route)) {
    answers[route] = null
    continue
  }
  const url = path.replace(/:\w+(\{[^}]*\})?\??/g, "x").replace(/\*$/, "x")
  const verb = method === "ALL" ? "GET" : method
  const response = await fetch(`http://127.0.0.1:${server.port}${url}`, {
    body: verb === "GET" ? undefined : "{}",
    headers: {
      "content-type": "application/json",
      origin: "http://spark.playground.localhost:13000",
    },
    method: verb,
    redirect: "manual",
  })
  answers[route] = response.status
}
console.log(JSON.stringify(answers))
process.exit(0)

export {}
