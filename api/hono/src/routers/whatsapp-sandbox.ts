import { sValidator } from "@hono/standard-validator"
import type { Session } from "@packages/auth"
import { openSim, type Sim } from "@packages/scripts/ops-wa/sim"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { z } from "zod"

import { chatSchema } from "@/lib/apps/whatsapp-chat"
import {
  ApiError,
  authErrorResponses,
  forbiddenErrorResponses,
  notFoundErrorResponses,
  validationErrorResponses,
} from "@/lib/error"
import { authMiddleware, createRateLimiter, guardWrites, requireConsoleRole } from "@/middlewares"

// Each act runs ops-wa's sender and bridge in this process, so a stuck client is stopped here.
export const sandboxLimiter = createRateLimiter({
  getUserId: (c) => c.get("session")?.userId,
  limit: 30,
  windowMs: 60_000,
})

const id = z.string().min(1).max(200)

export const sandboxBodySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open") }),
  z.strictObject({
    kind: z.literal("reply"),
    quote: id.optional(),
    text: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    kind: z.literal("vote"),
    of: id,
    values: z.array(z.string().min(1).max(200)).max(12),
  }),
])

export type SandboxAct = z.infer<typeof sandboxBodySchema>

// The one sandbox this API holds, in memory: open deals a fresh deck and drops the one before with its temp folder.
let current: Promise<Sim> | undefined

const deal = () => {
  const before = current
  current = openSim()
  void before?.then((sim) => sim.close()).catch(() => {})
  return current
}

// The WhatsApp app's sandbox, on a router of its own beside the apps router, so the live chat's routes never import the sender or the bridge it runs.
export const whatsappSandboxRouter = new Hono<{ Variables: Session }>()
  .use("/*", guardWrites)
  .use("/*", authMiddleware)
  .use("/*", requireConsoleRole("owner"))
  .post(
    "/",
    describeRoute({
      tags: ["Apps"],
      description:
        "The WhatsApp app's sandbox: ops-wa's own sender and bridge over a made-up deck of cards and a socket in memory, so nothing reaches a real number, a real card or ops-wa's folder. open deals a fresh deck; reply types a message as you, quoting one by its id or not; vote picks a poll's options by their text, all of them at once. Each answers with the sandbox's whole chat, in the live chat's shape. 404 for a message or an option its chat does not hold.",
      responses: {
        200: {
          description: "OK",
          content: { "application/json": { schema: resolver(z.object({ data: chatSchema })) } },
        },
        ...validationErrorResponses,
        ...authErrorResponses,
        ...forbiddenErrorResponses,
        ...notFoundErrorResponses,
      },
    }),
    sandboxLimiter,
    sValidator("json", sandboxBodySchema, (result) => {
      if (!result.success) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid input", { issues: result.error })
      }
    }),
    async (c) => {
      const act = c.req.valid("json")
      const sim = await (act.kind === "open" || !current ? deal() : current)
      const lines = act.kind === "open" ? sim.lines : await sim.act(act)
      if (!lines) {
        throw new ApiError(
          404,
          "NOT_FOUND",
          "The sandbox's chat holds no such message or option: start it over",
        )
      }
      return c.json({ data: { lines } })
    },
  )
