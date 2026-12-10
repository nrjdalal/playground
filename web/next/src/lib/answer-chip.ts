import { ANSWER_LEAD, payloadOf, questionNotes } from "@packages/config/inbox"

// What the chat shows for an Inbox answer line: the card's #iN, the option you picked, every option you ticked on a multiSelect ask, each question's pick for a multi-question answer, or else the verb, and your note, then a multi-question answer's comment on each question beside its pick.
export type AnswerChip = {
  id: string
  label: string
  note: string | null
  ref: string
}

// Pure: the chip for a message that is one [inbox-answer] line, or null for any other text and for a line that does not parse, which then shows as written.
export const answerChipOf = (text: string): AnswerChip | null => {
  if (!text.trimStart().startsWith(ANSWER_LEAD)) return null
  const payload = payloadOf(text.trim())
  if (!payload) return null
  const several = payload.options ?? payload.picks
  const notes = [payload.comment?.trim(), ...questionNotes(payload.picks, payload.comments)]
  return {
    id: payload.id,
    label: several?.length
      ? several.map((pick) => `${pick.letter}. ${pick.label}`).join(" · ")
      : (payload.option?.label ?? payload.verb),
    note: notes.filter(Boolean).join("\n\n") || null,
    ref: payload.ref,
  }
}
