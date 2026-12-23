import { auth, authFor } from "@packages/auth"
import { isAPIError } from "better-auth/api"
import { makeSignature } from "better-auth/crypto"
import type { Context } from "hono"
import { setCookie } from "hono/cookie"

import { ApiError } from "@/lib/error"

// A new session for one user and its cookie's name and signed value, as better-auth signs it; the relay carries it in process alone, so it never reaches a browser.
export async function sessionCookie(
  userId: string,
  { $context } = auth,
): Promise<{ name: string; value: string }> {
  const ctx = await $context
  const session = await ctx.internalAdapter.createSession(userId)
  const value = `${session.token}.${await makeSignature(session.token, ctx.secret)}`
  return { name: ctx.authCookies.sessionToken.name, value }
}

// Signs the browser in as one user with no password or provider: a session made on the server and its signed cookie set as better-auth sets it. Only routes that have proved who asks call it: the agent route and onboarding, that the request comes from this machine, and the tunnel's route, that it holds the one-time link.
export async function signInAs(c: Context, userId: string): Promise<void> {
  const own = authFor(c.req.header("origin"))
  const ctx = await own.$context
  const { value: signed } = await sessionCookie(userId, own).catch((err: unknown) => {
    // better-auth's own error type, which errorHandler would answer as a 500
    if (isAPIError(err) && err.body?.code === "BANNED_USER") {
      throw new ApiError(403, "FORBIDDEN", err.message)
    }
    throw err
  })
  const { name, attributes } = ctx.authCookies.sessionToken
  setCookie(c, name, signed, {
    path: attributes.path,
    maxAge: attributes.maxAge,
    httpOnly: attributes.httpOnly ?? true,
    secure: attributes.secure,
    sameSite: attributes.sameSite ?? "Lax",
    domain: attributes.domain,
  })
}
