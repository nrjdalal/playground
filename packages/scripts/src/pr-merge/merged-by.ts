// Pure: the PR numbers a card's row merges, `Merge #<n>, #<n> as shown`, with or without ` (Recommended)` after it; none for any other label.
export const mergedBy = (label: string): number[] => {
  const list = /^Merge (#\d+(?:, #\d+)*) as shown(?: \(Recommended\))?$/.exec(label)?.[1] ?? ""
  return [...list.matchAll(/#(\d+)/g)].map((number) => Number(number[1]))
}
