import { sValidator } from "@hono/standard-validator"
import type { Session } from "@packages/auth"
import { RECIPIENT } from "@packages/settings/locked-copy"
import { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { createMiddleware } from "hono/factory"
import { z } from "zod"

import { ApiError, conflictErrorResponses, validationErrorResponses } from "@/lib/error"
import { computerName, copyProof, copyView } from "@/lib/store/locked-copy"
import { authMiddleware, guardWrites, requireConsoleRole } from "@/middlewares"
import { refuseAgentOffFixture, refuseAgentReadOffFixture } from "@/middlewares/agent"
import { done, responses } from "@/routers/store"

// A refusal that carries no word of what was sent, so a recovery key pasted into the wrong call comes back in no answer.
const invalidKey = (result: { success: boolean }) => {
  if (!result.success) throw new ApiError(400, "VALIDATION_ERROR", "That is no key this step takes")
}

const noStore = createMiddleware(async (c, next) => {
  await next()
  c.header("cache-control", "no-store")
})

const proof = copyProof()

// Settings > Locked copy, for the owner's own browser alone: its reads name what the secret store holds, so the agent sign-in is refused on them too, and the relay lists none of these routes.
export const lockedCopyRouter = new Hono<{ Variables: Session }>()
  .use("/*", guardWrites)
  .use("/*", authMiddleware)
  .use("/*", requireConsoleRole("owner"))
  .use("/*", refuseAgentOffFixture)
  .use("/*", refuseAgentReadOffFixture)
  .use("/*", noStore)
  .get(
    "/",
    describeRoute({
      tags: ["Settings"],
      description:
        "What the locked copy of the secret store takes and what stays, by name alone, and how the last copy stands; off says why none can be made",
      ...responses(),
    }),
    async (c) => c.json({ data: { ...(await copyView()), computer: computerName() } }),
  )
  .post(
    "/lock",
    describeRoute({
      tags: ["Settings"],
      description:
        "Lock the secret store in memory to a recovery key's public half and give the file's header, which the browser opens with the key, and the check's id; nothing is saved",
      ...responses(validationErrorResponses, conflictErrorResponses),
    }),
    sValidator("json", z.strictObject({ recipient: z.string().regex(RECIPIENT) }), invalidKey),
    async (c) => {
      const { header, id } = done(await proof.lock(c.req.valid("json").recipient))
      return c.json({ data: { header, id } })
    },
  )
  .post(
    "/prove",
    describeRoute({
      tags: ["Settings"],
      description:
        "Open the waiting copy with its own file key, compare it with the store and save it when every item matches; the answer is a count alone",
      ...responses(validationErrorResponses, conflictErrorResponses),
    }),
    sValidator(
      "json",
      z.strictObject({ fileKey: z.string().regex(/^[0-9a-f]{32}$/), id: z.uuid() }),
      invalidKey,
    ),
    async (c) => {
      const { fileKey, id } = c.req.valid("json")
      const { match, saved, total } = done(
        await proof.prove({ fileKey: Uint8Array.from(Buffer.from(fileKey, "hex")), id }),
      )
      return c.json({ data: { match, saved, total } })
    },
  )
