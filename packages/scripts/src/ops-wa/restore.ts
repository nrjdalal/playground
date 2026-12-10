import { readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"

const SET_ASIDE = /^auth\.(\d+)\.old$/

// wa relink --restore: the newest link relink set aside that WhatsApp had registered goes back in place as auth, and the current auth is set aside in its stead, both by rename inside the guarded folder, so a link set aside for a fault that was not a logout comes back with no new pairing; it answers what it moved, or why it moved nothing.
export const restoreLink = async (
  dir: string,
  now: number,
  holds: (pid: number) => boolean,
): Promise<{ refusal: string } | { aside?: string; restored: string }> => {
  const holder = Number(
    await Bun.file(join(dir, "lock"))
      .text()
      .catch(() => ""),
  )
  if (holder && holds(holder))
    return { refusal: `ops-wa is running (pid ${holder} holds the auth state), so stop it first` }
  const names = await readdir(dir).catch(() => [] as string[])
  const asides = names
    .filter((name) => SET_ASIDE.test(name))
    .sort((a, b) => Number(SET_ASIDE.exec(b)![1]) - Number(SET_ASIDE.exec(a)![1]))
  if (asides.length === 0)
    return { refusal: "there is no set-aside link (auth.<time>.old) to put back" }
  let restored: string | undefined
  for (const name of asides) {
    const creds = await Bun.file(join(dir, name, "creds.json"))
      .json()
      .catch(() => ({}))
    if ((creds as { registered?: boolean }).registered) {
      restored = name
      break
    }
  }
  if (!restored)
    return {
      refusal: `none of the set-aside links (${asides.join(", ")}) was registered with WhatsApp, so a new pairing is the way back`,
    }
  let aside: string | undefined
  if (names.includes("auth")) {
    aside = `auth.${now}.old`
    await rename(join(dir, "auth"), join(dir, aside))
  }
  await rename(join(dir, restored), join(dir, "auth"))
  // the logged-out marker was the set-aside link's, so it goes as relink's does, or ops-wa's start would refuse the restored link
  await rm(join(dir, "logged-out"), { force: true })
  return aside ? { aside, restored } : { restored }
}
