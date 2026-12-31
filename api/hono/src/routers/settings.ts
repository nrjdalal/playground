import { sValidator } from "@hono/standard-validator"
import {
  extScopeSchema,
  listSettings,
  readSetting,
  resetSetting,
  runningSetting,
  setSetting,
  settingHistory,
  shownValue,
  unreadSettings,
} from "@packages/settings"
import { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"

import {
  conflictErrorResponses,
  notFoundErrorResponses,
  validationErrorResponses,
} from "@/lib/error"
import { dataDir } from "@/lib/sessions/paths"
import { oneWords } from "@/lib/store/one-word"
import { authMiddleware, guardWrites, requireConsoleRole, type StoreVariables } from "@/middlewares"
import { done, invalid, notFound, responses, whoOf, whyFields } from "@/routers/store"

// The keys a page reads outside Settings: the zone its times are in, and the harness the first dispatcher starts on. While a settings file does not read, they answer as sessions run, from the last good policy.json; every other key reads the files as before.
const RUNNING_KEYS = ["clock.ownerZone", "harness.alpha"]

const scopeQuery = z.strictObject({ org: z.string().optional() })

// Each row as the page reads it, a masked key's value by its last 4 characters (shownValue).
const shownRows = <R extends { key: string; value: unknown }>(rows: R[]): R[] =>
  rows.map((row) => ({ ...row, value: shownValue(row.key, row.value) }))

export const settingsRouter = new Hono<{ Variables: StoreVariables }>()
  .use("/*", guardWrites)
  .use("/*", authMiddleware)
  .use("/*", requireConsoleRole("owner"))
  .get(
    "/",
    describeRoute({
      tags: ["Settings"],
      description:
        "Every setting a piece defines, with its default and aliases, every row set at a scope, the values a session of your login reads (a job's row over its registry entry), and the settings' schemaVersion; a masked key's value (wa.alert, wa.device, wa.owner) shows its last 4 characters alone",
      ...responses(conflictErrorResponses),
    }),
    async (c) => {
      const list = listSettings(dataDir())
      const values = Object.fromEntries(
        Object.entries(list.values).map(([key, value]) => [key, shownValue(key, value)]),
      )
      return c.json({ data: { ...list, rows: shownRows(list.rows), values } })
    },
  )
  .get(
    "/:key",
    describeRoute({
      tags: ["Settings"],
      description:
        "One setting as a session of the org reads it: its value, its default and every row that sets it, an alias read through to its key, and a masked key's value by its last 4 characters alone; while a settings file does not read, clock.ownerZone and harness.alpha answer the value sessions run with, and no row",
      ...responses(notFoundErrorResponses, conflictErrorResponses),
    }),
    sValidator("query", scopeQuery, invalid),
    async (c) => {
      const data = dataDir()
      const key = c.req.param("key")
      const { org } = c.req.valid("query")
      const read =
        !org && RUNNING_KEYS.includes(key) && unreadSettings(data)
          ? runningSetting(data, key)
          : readSetting(data, key, org)
      if (!read) throw notFound(`setting ${key}`)
      return c.json({
        data: { ...read, rows: shownRows(read.rows), value: shownValue(read.key, read.value) },
      })
    },
  )
  .get(
    "/:key/why",
    describeRoute({
      tags: ["Settings"],
      description:
        "Every change to a setting, under its key and each alias, newest first, with who asked, how it came in and why, a masked key's values by their last 4 characters alone",
      ...responses(notFoundErrorResponses, conflictErrorResponses),
    }),
    async (c) => {
      const history = settingHistory(dataDir(), c.req.param("key"))
      if (!history) throw notFound(`setting ${c.req.param("key")}`)
      return c.json({
        data: history.map((entry) => ({
          ...entry,
          newValue: shownValue(entry.key, entry.newValue),
          oldValue: shownValue(entry.key, entry.oldValue),
        })),
      })
    },
  )
  .put(
    "/:key",
    describeRoute({
      tags: ["Settings"],
      description:
        "Set a setting at a scope with a reason; its key's schema checks the value, and a secret-shaped value is refused; the answer gives a masked key's value by its last 4 characters alone, and for owner.names each one-word entry with the tracked files trace-count's ownerName kind counts it in (oneWords)",
      ...responses(validationErrorResponses, conflictErrorResponses),
    }),
    sValidator(
      "json",
      z.strictObject({ ...whyFields, scope: extScopeSchema, value: z.unknown() }),
      invalid,
    ),
    async (c) => {
      const input = c.req.valid("json")
      const set = done(
        setSetting(dataDir(), { ...input, key: c.req.param("key") }, await whoOf(c, input)),
      )
      return c.json({
        data: {
          key: set.key,
          ...(set.key === "owner.names" && { oneWords: await oneWords(set.value as string[]) }),
          scope: set.scope,
          value: shownValue(set.key, set.value),
        },
      })
    },
  )
  .post(
    "/:key/reset",
    describeRoute({
      tags: ["Settings"],
      description: "Take a setting back to its default at a scope, with a reason",
      ...responses(validationErrorResponses, notFoundErrorResponses, conflictErrorResponses),
    }),
    sValidator("json", z.strictObject({ ...whyFields, scope: extScopeSchema }), invalid),
    async (c) => {
      const input = c.req.valid("json")
      const reset = done(
        resetSetting(
          dataDir(),
          { key: c.req.param("key"), scope: input.scope },
          await whoOf(c, input),
        ),
      )
      return c.json({ data: { key: reset.key, scope: reset.scope } })
    },
  )
