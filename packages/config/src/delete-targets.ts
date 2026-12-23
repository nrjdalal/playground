// The words a delete decision's what is read by, for the ask that takes it and the playground rm --card that carries it out.

// Pure: each word of a delete's what, stripped of the quotes and punctuation around it.
export const targetWords = (what: string): string[] =>
  what
    .split(/\s+/)
    .map((word) => word.replace(/^[`'"(]+|[`'",.;:)]+$/g, "").replace(/(.)\/$/, "$1"))
    .filter((word) => word !== "")
