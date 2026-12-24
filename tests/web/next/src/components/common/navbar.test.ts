import { expect, test } from "bun:test"
import { resolve } from "node:path"

const WEB = resolve(import.meta.dir, "../../../../../../web/next")

// Draws the hosted navbar and clicks its sign-in button, in a process of its own so the stand-ins reach no other test.
const RUN = `
const stand = (path, exports) =>
  Bun.plugin({ name: path, setup: (build) => void build.module(path, () => ({ exports, loader: "object" })) })
const buttons = []
stand("next/navigation", { usePathname: () => "/" })
stand("@/components/ui/button", { Button: (props) => (buttons.push(props), null), buttonVariants: () => "" })
stand("@/lib/auth/client", {
  authClient: { signIn: { social: async (body) => console.log("SAID " + JSON.stringify(body)) } },
})
const { createElement } = await import("react")
const { renderToStaticMarkup } = await import("react-dom/server")
const { Navbar } = await import("./src/components/common/navbar.tsx")
renderToStaticMarkup(createElement(Navbar))
buttons.find(({ children }) => [children].flat().includes("Sign in with GitHub")).onClick()
process.exit(0)
`

test("the hosted sign-in names the app's address for each reply", async () => {
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", RUN], {
    cwd: WEB,
    env: {
      HOME: process.env.HOME ?? "",
      NEXT_PUBLIC_API_URL: "https://made-up.api.playground.localhost",
      NEXT_PUBLIC_APP_URL: "https://made-up.playground.localhost",
      NEXT_PUBLIC_PLAYGROUND_HOSTED: "1",
      NODE_ENV: "local",
      PATH: process.env.PATH ?? "",
    },
    stderr: "pipe",
  })
  const [out, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  const said = out.match(/^SAID (.*)$/m)?.[1]
  if (!said) throw new Error(error || out)
  expect(JSON.parse(said)).toEqual({
    callbackURL: "https://made-up.playground.localhost",
    errorCallbackURL: "https://made-up.playground.localhost",
    provider: "github",
  })
})
