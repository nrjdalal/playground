import { waiterPidPath } from "../../../../../packages/scripts/src/stuck-alert"

// Resolves once name's wait has read its starting point, which its pid file says, so a line appended after it is new to the wait.
export const waitStarted = async (
  outbox: string,
  name: string,
  pid = process.pid,
): Promise<void> => {
  const file = waiterPidPath(outbox, name)
  const held = () =>
    Bun.file(file)
      .text()
      .catch(() => "")
  while ((await held()) !== String(pid)) await Bun.sleep(5)
}
