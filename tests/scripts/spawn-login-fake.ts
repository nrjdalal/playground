import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { minutesAgo, weekAt } from "./spawn-fake"

// the usage readings and stored logins the spawn-login tests start from
export const login = (account: string, week: number, written = minutesAgo(0)) =>
  JSON.stringify({ ...JSON.parse(weekAt(week)), account, writtenAt: written })
export const factoryUsage = (week: number) => login("factory@example.com", week)
export const storedLogin =
  (account: string, week: number, age = 0) =>
  (home: string) => {
    mkdirSync(join(home, ".playground", "ops", "usage"), { recursive: true })
    writeFileSync(
      join(home, ".playground", "ops", "usage", "stored-login.json"),
      login(account, week, minutesAgo(age)),
    )
  }
export const ownLogin = JSON.stringify({ oauthAccount: { emailAddress: "own@example.com" } })
