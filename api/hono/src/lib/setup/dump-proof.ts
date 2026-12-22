import { randomUUID } from "node:crypto"
import { statSync } from "node:fs"

import type { Run, RunResult } from "@/lib/setup/container"

// The proof a move's dump restores, taken before the live container stops: the dump and the live database's tables and row counts are read in one snapshot, so a write after it refuses nothing, and the copied dump is restored into a throwaway container of the same image and read the same way.

const GB = 1024 ** 3
const PROOF_LIMIT_MS = 10 * 60_000
const READY_TRIES = 30

const COUNTED = ["inbox_item", "session", "user"]
// Leaves out every pg_ schema, a live client's pg_temp_<n> included, since pg_dump dumps no temporary table.
const OWN_SCHEMAS = "schemaname <> 'information_schema' AND schemaname !~ '^pg_'"

// One line a table, then one a counted table with its rows.
const CENSUS = `SELECT format('table %I.%I', schemaname, tablename) FROM pg_tables WHERE ${OWN_SCHEMAS};
SELECT format('SELECT %L || count(*) FROM %I.%I', format('rows %I.%I ', schemaname, tablename), schemaname, tablename) FROM pg_tables WHERE ${OWN_SCHEMAS} AND tablename IN (${COUNTED.map((name) => `'${name}'`).join(", ")}) \\gexec`

const psql = (lines: string): string =>
  `psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$1" -d "$2" <<'SQL'\n${lines}\nSQL`

// psql holds the snapshot open while pg_dump reads it; ON_ERROR_STOP does not see a \! that fails, so a finished dump says dumped.
const DUMP = `export DUMP_USER="$1" DUMP_DB="$2" DUMP_FILE="$3"
${psql(`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \\gset
\\setenv DUMP_SNAPSHOT :snapshot
\\! pg_dump -Fc --snapshot="$DUMP_SNAPSHOT" -U "$DUMP_USER" -d "$DUMP_DB" -f "$DUMP_FILE" && echo dumped
SELECT 'size ' || pg_database_size(current_database());
${CENSUS}
COMMIT;`)}`

// one line, since the roll keeps only the last line of the move's output
export const said = (result: { code: number; stderr: string }) =>
  result.stderr
    .trim()
    .split(/\s*\n\s*/)
    .join("; ")
    .slice(0, 200) || `exit ${result.code}`

// Dumps db of the container name into its own path file; stdout holds the census the restore is proved against.
export const dumpWithCensus = async (
  docker: Run,
  name: string,
  user: string,
  db: string,
  file: string,
): Promise<RunResult> => {
  const result = await docker(["exec", name, "sh", "-c", DUMP, "sh", user, db, file])
  return result.code === 0 && !/^dumped$/m.test(result.stdout) ? { ...result, code: 1 } : result
}

// Pure: each table a census lists, and each counted table's rows.
const censusOf = (stdout: string) => {
  const lines = stdout.split("\n")
  return {
    rows: new Map(
      lines
        .filter((line) => line.startsWith("rows "))
        .map((line) => [line.slice(5, line.lastIndexOf(" ")), line.split(" ").at(-1)!]),
    ),
    tables: new Set(lines.filter((line) => line.startsWith("table ")).map((line) => line.slice(6))),
  }
}

// Pure: what the restore holds other than the live database's snapshot did, empty when they match.
const differences = (liveStdout: string, restoredStdout: string): string[] => {
  const live = censusOf(liveStdout)
  const restored = censusOf(restoredStdout)
  return [
    ...[...live.tables]
      .filter((table) => !restored.tables.has(table))
      .map((table) => `${table} is missing from the restore`),
    ...[...restored.tables]
      .filter((table) => !live.tables.has(table))
      .map((table) => `${table} is in the restore alone`),
    ...[...live.rows]
      .filter(([table, rows]) => restored.tables.has(table) && restored.rows.get(table) !== rows)
      .map(
        ([table, rows]) =>
          `${table} has ${restored.rows.get(table) ?? "no"} rows in the restore, not ${rows}`,
      ),
  ]
}

// Restores dumpPath into a throwaway container of image, removed with its volume whatever fails, and returns why the dump is not proved (null when it is) and, when Docker would not remove the throwaway, the line that does.
export async function proveDump({
  docker,
  dumpPath,
  image,
  limitMs = PROOF_LIMIT_MS,
  live,
  name,
  wait,
}: {
  docker: Run
  dumpPath: string
  image: string
  limitMs?: number
  live: string
  name: string
  wait: (ms: number) => Promise<void>
}): Promise<{ leftover: string | null; refused: string | null }> {
  const proof = `${name}-proof-${randomUUID().slice(0, 8)}`
  const inside = "/tmp/proof.dump"
  const late = Promise.withResolvers<never>()
  late.promise.catch(() => {})
  const checked = (what: string, result: RunResult): string => {
    if (result.code === 0) return result.stdout
    const full = /no space left on device/i.test(result.stderr)
    throw new Error(`${what}: ${full ? "Docker's disk is full" : said(result)}`)
  }
  const step = async (what: string, args: string[]) =>
    checked(what, await Promise.race([docker(args), late.promise]))
  let refused: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // outside the time limit, so the removal below never runs before Docker has made the container
    checked(
      "docker run",
      await docker([
        "run",
        "-d",
        "--name",
        proof,
        "-e",
        `POSTGRES_PASSWORD=${randomUUID().replaceAll("-", "")}`,
        image,
      ]),
    )
    timer = setTimeout(
      () => late.reject(new Error(`it took longer than its limit of ${limitMs / 1000} seconds`)),
      limitMs,
    )
    let ready = false
    for (let tries = 0; tries < READY_TRIES && !ready; tries++) {
      if (tries > 0) await wait(1_000)
      // over TCP, since the image's first start answers on the socket before it restarts
      const answer = docker(["exec", proof, "pg_isready", "-h", "127.0.0.1"])
      ready = (await Promise.race([answer, late.promise])).code === 0
    }
    if (!ready) {
      throw new Error(
        `Postgres in the throwaway container did not answer in ${READY_TRIES} seconds`,
      )
    }
    // The live database writes to the same disk, so a restore that would fill it never starts: the database, the dump's copy and 1 GB of write-ahead log.
    const disk = await step("reading the free disk space", [
      "exec",
      proof,
      "df",
      "-Pk",
      "/var/lib/postgresql",
    ])
    const free = Number(disk.trim().split("\n").at(-1)!.split(/\s+/)[3]) * 1024
    const needed = Number(/^size (\d+)$/m.exec(live)?.[1]) + statSync(dumpPath).size + GB
    if (!(free >= needed)) {
      throw new Error(
        `the restore needs ${(needed / GB).toFixed(1)} GB of free disk space, and Docker has ${(free / GB).toFixed(1)} GB`,
      )
    }
    await step("copying it in", ["cp", dumpPath, `${proof}:${inside}`])
    await step("the restore", [
      "exec",
      proof,
      "pg_restore",
      "--exit-on-error",
      "--no-owner",
      "--no-acl",
      "-U",
      "postgres",
      "-d",
      "postgres",
      inside,
    ])
    const restored = await step("reading the restore", [
      "exec",
      proof,
      "sh",
      "-c",
      psql(CENSUS),
      "sh",
      "postgres",
      "postgres",
    ])
    refused = differences(live, restored).join("; ") || null
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error)
  } finally {
    clearTimeout(timer)
  }
  const removed = await docker(["rm", "-f", "-v", proof])
  const left = removed.code !== 0 && !/no such container/i.test(removed.stderr)
  return {
    leftover: left ? `remove the throwaway copy with: docker rm -f -v ${proof}` : null,
    refused,
  }
}
