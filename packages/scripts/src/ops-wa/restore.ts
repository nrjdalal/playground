export const restoreLink = async (
  _dir: string,
  _now: number,
  _holds: (pid: number) => boolean,
): Promise<{ refusal: string } | { aside?: string; restored: string }> => ({ refusal: "" })
