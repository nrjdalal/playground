// A value as JSON when it parses as JSON, else the words as a string, so `set ui.theme dark` needs no quotes.
export const valueOf = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
