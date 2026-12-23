// Asks gh where its active github.com login lies, for Linux: with no session bus, so no keyring service starts or answers (a Mac's Keychain needs no bus), and a proxy that refuses at once, since gh also tries the login on GitHub and hangs with the network.
export const GH_LOGIN = [
  "env",
  "DBUS_SESSION_BUS_ADDRESS=disabled:",
  "HTTPS_PROXY=http://127.0.0.1:9",
  "NO_PROXY=",
  "no_proxy=",
  "gh",
  "auth",
  "status",
  "-h",
  "github.com",
  "--json",
  "hosts",
]

// Pure: what GH_LOGIN's answer names: the path of gh's own file, or "default" for a login in no file, which the keyring keeps; null without a login, or from a gh that prints no such list.
export const ghLoginSource = (hosts: string): string | null => {
  try {
    const logins = JSON.parse(hosts).hosts["github.com"] as Record<string, unknown>[]
    const source = logins.find((login) => login.active)?.tokenSource
    return typeof source === "string" ? source : null
  } catch {
    return null
  }
}
