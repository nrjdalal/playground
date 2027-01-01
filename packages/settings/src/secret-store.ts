import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"

// The secret store of a machine with no Keychain: each item a mode-600 file <service>/<account> in one mode-700 folder, which the `security` command (packages/scripts/src/security/cli.ts) serves and the locked copy (locked-copy.ts) reads.

export type ItemName = { account: string; service: string }

export const storeDir = (data: string) => join(data, "secrets", "keychain")

// What the Vault app keeps about the store's items beside their values (vault-details.ts), next to the store.
export const detailsFile = (store: string) => join(dirname(store), "vault-details.json")

// Each part one file name, its dots encoded too, so no service or account names a folder outside the store.
const part = (word: string) => encodeURIComponent(word).replaceAll(".", "%2E")

export const serviceDir = (store: string, service: string) => join(store, part(service))

export const itemFile = (store: string, { account, service }: ItemName) =>
  join(serviceDir(store, service), part(account))

export const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"

// The names in a folder of the store, none when it is not there; saveItem's temporary files start with a dot, which part() never leaves in a name.
export const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir)
      .filter((name) => !name.startsWith("."))
      .sort()
  } catch (error) {
    if (absent(error)) return []
    throw error
  }
}

// Every item by name alone, no value read.
export const itemNames = (store: string): ItemName[] =>
  namesIn(store).flatMap((service) =>
    namesIn(join(store, service)).map((account) => ({
      account: decodeURIComponent(account),
      service: decodeURIComponent(service),
    })),
  )

export const readItem = (store: string, name: ItemName): Buffer =>
  readFileSync(itemFile(store, name))

// When the store last changed, as the newest time on its folders, which a save and a removal move and a read does not, and on its details; 0 with no store.
export const storeChangedAt = (store: string): number =>
  Math.max(
    0,
    ...[store, detailsFile(store), ...namesIn(store).map((service) => join(store, service))].map(
      (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0,
    ),
  )

// The file is made at mode 600 beside its place and renamed onto it, so no reader ever finds it wider or half written.
export const saveItem = (file: string, value: string) => {
  mkdirSync(dirname(file), { mode: 0o700, recursive: true })
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`)
  const fd = openSync(temp, "wx", 0o600)
  try {
    try {
      writeSync(fd, value)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, file)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}
