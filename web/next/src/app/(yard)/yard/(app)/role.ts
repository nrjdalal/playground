import { auth } from "@/lib/auth"

// The signed-in member's rung for a Yard page, read past the cookie cache as the layout reads it, so a just-changed role shows at once. With no word from the API it throws, since a page opened by a click runs no layout again: the error page draws the retry state, never a page that reads as no rung.
export const yardRole = async () => {
  const session = await auth.api.getSession({ disableCookieCache: true })
  return session?.user.role ?? null
}
