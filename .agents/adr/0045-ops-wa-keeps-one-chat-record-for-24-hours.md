# ops-wa keeps one chat record for 24 hours

The owner asked for a WhatsApp panel on the Dashboard that mirrors the real chat between ops-wa and the owner's number, live, drawn as the phone draws it.
ops-wa keeps only pieces of that chat: the last sends' ids in `own.json`, text parts in `ours.json`, and the owner's and the guest's words for 24 hours in `messages.json` ([ADR 0037](0037-wa-send-sends-a-location-a-quote-an-edit-and-a-delete.md)), and no file keeps a poll's options, a file's name, a reaction or an edit's old words.
So by [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0037: its 24 hours for the owner's words now holds for `chat.jsonl` too, and every other line of it still holds.

## Decision

- **One record, `chat.jsonl`**, in ops-wa's own folder beside its other state files, written whole and to its owner alone (mode 600, `writeAtomic`), behind `no-raw-wa` as the rest of that folder is (`packages/scripts/src/ops-wa/chat.ts`).
- **One line per message or update**, from the owner or from ops-wa: its id, time and content, a text with its quote, an edit, a delete, a file, a location, a poll, a vote, a reaction, a pin or a receipt, in the shape the panel's chat route reads field for field.
- **A file is kept by its kind, name and size, never its bytes**: the writer keeps each kind's own fields alone, so a thumbnail or the bytes a caller hands in never reach the record.
- **24 hours, the span `messages.json` keeps the owner's words for**: each write drops the lines a day old, and `readChat` leaves them out, so no word shows past its day while the file waits for its next write.
- **No secret shape**: the writer hides each token, key or password shape in every string of a line (`hideSecrets`), the owner's own words included, so none lands in the record.
- **One reader, `readChat(dir, since)`**, which parses the file and nothing else, and imports no WhatsApp client code, which a test holds, so a reader of the record reaches no send.

## Consequences

- The panel can draw every message and update of the last day, polls, files, reactions and edits included, from one file.
- The owner's and ops-wa's words, a poll's options and a file's name sit in `chat.jsonl` for 24 hours, beside `messages.json`, until the next message after them comes in.
- The bridge and the sender write the record (`record.ts`), the owner's own chat alone: the alert number, a guest and a group write nothing, a line with the same id and kind is kept once, and a failed write is logged by kind and code, and a failed or slow one never delays or repeats a message, and a queue past 200 waiting lines drops the newest; a restart between a send and its write can leave that one line missing, never a second send.
