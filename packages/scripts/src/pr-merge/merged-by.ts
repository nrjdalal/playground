// Pure: the PR numbers a card's row merges, `Merge #<n>, #<n> as shown`; none for any other label.
export const mergedBy = (label: string): number[] => {
  const list = /^Merge (#\d+(?:, #\d+)*) as shown$/.exec(label)?.[1] ?? ""
  return [...list.matchAll(/#(\d+)/g)].map((number) => Number(number[1]))
}
