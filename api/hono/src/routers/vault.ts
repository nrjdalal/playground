import { sValidator } from "@hono/standard-validator"
import type { Session } from "@packages/auth"
import { DETAILS } from "@packages/settings/vault-details"
import { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"

import {
  ApiError,
  conflictErrorResponses,
  notFoundErrorResponses,
  validationErrorResponses,
} from "@/lib/error"
import { revealItem, saveItemDetails, vaultView } from "@/lib/store/vault"
import { authMiddleware, guardWrites, requireConsoleRole } from "@/middlewares"
import { storeGuards } from "@/routers/locked-copy"
import { done, responses } from "@/routers/store"

const item = { account: z.string().min(1).max(200), service: z.string().min(1).max(200) }

// Names the fields that do not fit and nothing that was sent, since a password can land in a wrong one.
const invalid = (result: {
  error?: readonly { path?: readonly unknown[] }[]
  success: boolean
}) => {
  if (result.success) return
  const fields = [...new Set(result.error?.map(({ path }) => String(path?.[0] ?? "the item")))]
  throw new ApiError(400, "VALIDATION_ERROR", `This does not fit: ${fields.join(", ")}`)
}

// The Vault app, for the owner's own browser alone, as its locked copy is: the list names what the secret store holds, a reveal gives one value in its answer and nowhere else, and the relay lists none of these routes. Names travel in the body, so none reaches a log of addresses.
export const vaultRouter = new Hono<{ Variables: Session }>()
  .use("/*", guardWrites, authMiddleware, requireConsoleRole("owner"), ...storeGuards)
  .get(
    "/",
    describeRoute({
      tags: ["Vault"],
      description:
        "Playground's own items in the secret store, by name alone, each with its folder, kind, login, website and notes; off says why there is no list",
      ...responses(conflictErrorResponses),
    }),
    (c) => {
      const { items, off } = done(vaultView())
      return c.json({ data: { items, off } })
    },
  )
  .post(
    "/details",
    describeRoute({
      tags: ["Vault"],
      description:
        "Save an item's folder, kind, name, login, website and notes, beside the store; its value stays as it is",
      ...responses(validationErrorResponses, notFoundErrorResponses, conflictErrorResponses),
    }),
    sValidator("json", DETAILS.extend(item), invalid),
    (c) => {
      const { account, service, ...details } = c.req.valid("json")
      done(saveItemDetails({ account, service }, details))
      return c.json({ data: { saved: true } })
    },
  )
  .post(
    "/reveal",
    describeRoute({
      tags: ["Vault"],
      description: "One item's value, for a Show or a Copy on the page",
      ...responses(validationErrorResponses, notFoundErrorResponses, conflictErrorResponses),
    }),
    sValidator("json", z.strictObject(item), invalid),
    (c) => {
      const { value } = done(revealItem(c.req.valid("json")))
      return c.json({ data: { value } })
    },
  )
