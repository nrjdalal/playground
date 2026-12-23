# A plain yes counts by when it was typed

[ADR 0050](0050-a-send-waits-behind-an-open-question.md) settles a question on a plain yes that ops-wa handles while the question is all the owner got since his last typed message.
ops-wa handles one thing at a time, so a yes typed for something else can wait while a question goes out, and then settle a question he had not seen.
A yes that quotes the question has no such doubt.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0041 and 0050, whose other rules hold unchanged.

## Decision

- **A plain yes or no settles a question only when he typed it after ops-wa's last line about that question went out.** The last line is the question, the question again, or the line a reaction gets. `confirm.json` keeps its time, and WhatsApp's own time on the message says when he typed it.
- **One typed earlier runs nothing and gets the question again**, and so does one with no time from WhatsApp.
- **The question on his own message follows this rule too**, `settings set --from-owner-msg`, not a session's proposal alone.
- **A yes that quotes a message counts as before**, whenever it was typed.
- **"Since his last typed message" counts from when he typed that message too**, so a line sent while it waited to be handled counts as something else he got.
- **A message he typed before the question lets no session's text pass it**, however late ops-wa handled it, so his next plain yes still has one question to settle.

## Consequences

- WhatsApp gives whole seconds, rounded down, so a yes typed in the second the line went out, or the instant after, gets the question again.
- The two times come from two clocks, his phone's or WhatsApp's and this machine's. A machine clock some seconds behind leaves a gap of those seconds, and one ahead asks the question again for a yes typed that soon.
