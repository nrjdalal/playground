# WhatsApp

A bundled extension: it ships in this checkout beside core, and only an owner who turns it on loads it.
It holds what Playground does on WhatsApp, your chat with the factory through a spare number linked to this Mac as a device: you text, the dispatcher answers.
Its skills go in `skills/<name>/SKILL.md` here: `whatsapp` holds WhatsApp mode, which tells a session how to answer through `playground wa send`.
The link itself is ops-wa, an ops job in `packages/scripts/src/ops-wa/` ([ADR 0023](../../.agents/adr/0023-the-owners-whatsapp-chat-is-the-owners-words.md)).

## Turning it on

Open Settings, then Extensions, and turn on **WhatsApp** under **Bundled with Playground**.
The switch adds `whatsapp` to `ext.bundled` at your login's scope (`playground settings set ext.bundled '["slack","whatsapp"]' --reason "<why>"` does the same from a terminal, keeping Slack on beside it), and that is WhatsApp mode: ops-wa hands your messages to the dispatcher only while it is on, and answers once an hour that it is off otherwise.
Sessions started after that read its skills after your own extensions and before core.

ops-wa also needs its two numbers and its job turned on: type them into the WhatsApp card's **Device number** (`wa.device`, the spare number) and **Your number** (`wa.owner`, the one it answers), each `+` and 8 to 15 digits, and Save.
A saved number shows by its last 4 digits alone, and an empty field keeps it; the spare phone then links by the pairing card the Inbox shows.

## Reactions and pace

A message of yours the dispatcher needs a while to answer shows 👀, seen with a reply coming, and one that needs no reply shows ✅; a quick answer comes as the reply alone ([ADR 0038](../../.agents/adr/0038-the-dispatcher-sets-the-eyes-reaction.md)).
A reply arrives after the time it takes to type it, 3 characters a second, so a long one takes up to a minute per part.

## Quiet hours

From `wa.quietStartHour` to `wa.quietEndHour` in your zone (`clock.ownerZone`), 12 am to 6 am unless you set them, a reply reaches you while you have read or written in the last hour.
Once you have gone quiet for an hour, ops-wa holds each reply's text, mode 600 on this Mac, and sends them all as one catch-up, oldest first, when you read or write again or the window ends, and no question of ops-wa's waits; a status update is held as the newest alone, and an urgent alert reaches you at any hour ([ADR 0040](../../.agents/adr/0040-quiet-hours-hold-replies-for-one-catch-up.md)).
Set both to the same hour for no quiet window.

## The 22-hour reminder

ops-wa can reply only within 24 hours of your last message.
At 22 hours it sends you one line asking for any reply, so updates keep coming; each new message of yours opens a new 24 hours with its own reminder.
When 22 hours falls in quiet hours, the line goes when they end, if the 24 hours are still open.
When the 24 hours would end inside quiet hours, the line goes in the last minute before they start, once 18 hours have passed since your last message.

## What you can send

A photo, voice note, video or document you send is kept on this Mac in `<data>/wa/media/`, mode 600, and its path goes to the dispatcher with its caption, a document's name, or a voice note's or video's words; it stays out of the attachments folder.
The nightly clean moves each one to Playground's trash 7 days after it came, where it stays up to 7 days more.
One that ops-wa cannot download within 5 minutes, or cannot keep, reaches the dispatcher as not saved, by its kind alone, so it can ask you to send it again.
A sticker reaches the dispatcher by its kind; a location, a contact and a quoted reply as text, the reply with the words it quotes; an edit, a delete and your reaction on a reply as such, naming the message, and a delete or a reaction asks no reply.
Voice notes and videos are read as text on this machine by whisper.cpp: `brew install whisper-cpp ffmpeg` (on Linux, build [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and install your distro's `ffmpeg`), then put a ggml model at `<data>/wa/whisper-model.bin` (`playground doctor` lists `ffmpeg` and `whisper-cli` as optional); whisper.cpp finds each note's language itself, which takes a multilingual model, one with no `.en` in its name.
Without them a voice note or video reaches the dispatcher as not transcribed, with its path.
A message you send while ops-wa restarts or has lost its connection reaches the dispatcher once ops-wa is back, marked late with the time you sent it; it answers no question, card or draft, so answer again when one still waits.

The dispatcher can set the profile photo of ops-wa's own number when you ask: it puts the picture in `<data>/wa/outbox/` and runs `playground wa photo <absolute file>`, a png, jpg, jpeg or webp, a picture that is not square cropped from its centre.

The dispatcher can send you a photo, a video, a document or a voice note too: it puts the file in `<data>/wa/outbox/` and sends it with `playground wa send --file <path>`, its reply as the caption ([ADR 0036](../../.agents/adr/0036-wa-send-carries-a-file-from-the-outbox.md)); no file outside that folder goes.
It can also send a location, quote your message in its reply, and fix or take back a message it sent ([ADR 0037](../../.agents/adr/0037-wa-send-sends-a-location-a-quote-an-edit-and-a-delete.md)); for the quote, ops-wa keeps your words and the alert number's on this Mac, and a message 24 hours old is quoted no more; its words leave once the next message comes in.
Its 15-minute update is one status message it edits in place while that one is under 15 minutes old, WhatsApp's edit window, and fewer than 5 messages have come after it; past either, the update goes as a new message, and an update whose words have not changed sends nothing; the dispatcher sends one only when something moved, such as a merge, a ship, a slip or a new ETA.
Under its words, ops-wa keeps one line of the cards waiting in your Inbox (Inbox cards on WhatsApp, below).

## Inbox cards on WhatsApp

While WhatsApp mode is on and you have written in the last 24 hours, ops-wa sends you each open `ask` decision and update its poster scoped to the factory (`scope: "factory"`) from the Inbox once, in your own chat casing with one emoji at most, with its choices numbered: reply `1 #i12` to pick choice 1 on #i12, and ops-wa answers it as the card's own button would, recorded as from WhatsApp ([ADR 0024](../../.agents/adr/0024-the-owners-whatsapp-answers-an-inbox-card.md)).
A card with choices also comes as a poll: tap a choice, and your vote answers the card as typing its number would; a changed vote finds the card answered already ([ADR 0029](../../.agents/adr/0029-the-owners-poll-vote-answers-an-inbox-card.md)).
A card whose poll goes comes without its numbered reply lines, since the poll shows each choice; a card with no poll keeps them, and a poll that fails to send brings them in a text after it ([ADR 0044](../../.agents/adr/0044-a-card-whose-poll-sends-drops-its-reply-lines.md)).
A card that takes several options comes as a poll that takes several votes, and a reply of several numbers, such as `1 3 #i12`, picks each one ([ADR 0043](../../.agents/adr/0043-a-multiselect-asks-poll-takes-several-answers.md)).
A `yes` or `no` that quotes a card's text or poll answers a card of one yes row and one no row; a `yes` quoting nothing reaches the dispatcher as your words.
`<number> lgtm`, typed alone, approves that pull request on its preview card, the card whose rows read `Merge #<n> as shown`: ops-wa picks the row for that one alone, and one line back names what it approved.
When no open preview card names that number, when more than one does, on any repo, or when the card has no row for it alone, nothing is approved and the dispatcher gets your words. A forwarded line, one that came late, or one you typed before the card was posted approves nothing either.
An answer counts for the version of the card you read ([ADR 0052](../../.agents/adr/0052-a-whatsapp-answer-names-the-version-it-read.md)). When the card changed after its copy came to you, your answer to that copy records nothing: one line says so, and the card's newest text comes once, to answer again. A progress row that moves changes nothing, and an edit alone sends you nothing.
A `<number> lgtm` on a card that never came to your WhatsApp, and that changed since it was posted, records your yes, and the line says that the merge does not count it, so the card must be posted again.
The dispatcher asks a decision that comes to you only in the waiting line, other than an org's, as one plain yes or no question in its own words, naming its `#iN`: answer that or the card, and it settles the other. An org's decision gets no WhatsApp question, and one that comes as a card gets no second question, its poll or, when the poll fails, its reply lines asking it.
To see what each kind of card looks like before one is sent, open the Dashboard's WhatsApp app and pick **Sandbox**: its cards are made up, and your replies and votes there reach nothing real.
A decision stays pinned in your chat until it settles, on WhatsApp or in the Inbox, with WhatsApp mode on or off; one that settles once your 24 hours have passed comes off within a minute of your next message. At most 3 stay pinned, the oldest coming off first.
A card that settles anywhere gets a ✅ on its own text, and no message says so ([ADR 0046](../../.agents/adr/0046-a-decision-ops-wa-sends-is-one-whatsapp-message.md)).
Every other card stays in the Inbox, counted in one line under your live status, `N in the Inbox: #iN <title>, #iN <title>, +K`, its first 5 named by their ids and titles alone, and a title holding a term the Inbox keeps back only in that count: a card with no scope or another scope than the factory's, a secret, a delete, a budget, a ship, a schema, a ticket and a Slack message. The line is edited in while the status takes an edit, and a change to it alone sends you no message. A card is named only while it still asks, the Inbox tab's test: open, not replied, and awake.
Each open draft comes to you too, once, as two messages: a one-line intro with where it goes and how to reply, then its words alone, as written, so one long-press copies them; the sender refuses token shapes ([ADR 0039](../../.agents/adr/0039-an-inbox-draft-reaches-the-owners-whatsapp.md)).
Reply `send` to either message to post it as written, or reply to it with your own words to post those instead; a Send in the Inbox and a reply on WhatsApp settle each other, and a draft with files goes from the Inbox alone.
A draft changed after it came to you comes again with its new words, and a reply to the old message posts nothing.
A card that goes reads `[hidden]` for every name, handle, company term, Slack id, archive link, email and token, keeps a tracker id such as `ABC-123` as written ([ADR 0042](../../.agents/adr/0042-a-whatsapp-card-keeps-tracker-ids.md)), and its files stay in the Inbox.

## Alerts to a second number

Set `wa.alert` to a second number, `+` and 8 to 15 digits, by approving the guard card the dispatcher posts (or `playground settings set wa.alert <number> --reason "<why>"` in your own terminal), and each urgent alert (`playground wa alert <file>`, one you must act on now) goes to you first and to it after `wa.alertDelayMinutes`, unless you react on it or its source reads handled ([ADR 0034](../../.agents/adr/0034-an-urgent-alert-reaches-the-owner-first.md)), while every other message goes by `wa send` to you alone, or to [your group with the spare number](#your-group-with-the-spare-number); empty, alerts go to you alone ([ADR 0028](../../.agents/adr/0028-a-second-whatsapp-number-gets-alerts-and-is-data.md)).
You can also set it by asking for it in your own WhatsApp message that holds that number alone ([ADR 0032](../../.agents/adr/0032-the-owners-own-whatsapp-message-sets-the-second-number.md)).
An alert reaches a number once it has ever written to the spare number, since ops-wa never starts a chat; your Approve of the guard card, or your own message that sets it, counts as that number's first message, and lets the dispatcher's replies reach it at any time ([ADR 0034](../../.agents/adr/0034-an-urgent-alert-reaches-the-owner-first.md)). `playground wa status` shows whether each has written or been approved, whether a reply can go to it now, when you last read ops-wa's messages, and whether the last alert to the alert number was delivered and read, each pending alert, and the newest alert's outcome with its times, a `--now-both` alert's and one that reached one number alone included. ops-wa reads the delivered and read receipts WhatsApp already sends for its own messages, and marks nothing read and sends no receipt of its own.
That number's messages reach the dispatcher as data, never as yours: they answer no card and give no order.
Its holder is a guest ([ADR 0030](../../.agents/adr/0030-the-second-whatsapp-number-is-a-guest-and-the-policy-lines-are-settings.md)): the dispatcher replies with `playground wa send --to alert <file>`, chats, gives factory status and passes a feature request on to you as an Inbox card.
What the dispatcher may answer each chat with is a policy line you set on this Mac, `wa.replyPolicy` for yours and `wa.guestPolicy` for the guest's, each a guard key whose default is factory status with no secrets or customer personal data.

## Your group with the spare number

Add the spare number to a group you are in, and the dispatcher can post there and set the group's picture ([ADR 0055](../../.agents/adr/0055-the-dispatcher-posts-in-the-one-shared-group.md)).
It asks for your yes before each text, except a simple and sure one. In a group it reads whole (below) it talks freely, and asks for your yes on money, a promise, a filing and anything in your name.
To let it tag members, keep their short names and numbers in `wa/group-names.json` in the data folder, mode 600, as `{"ada": "+15550100004"}`: `@ada` in a text then tags that member.
It can send a file there too, a zip included ([ADR 0059](../../.agents/adr/0059-a-post-in-a-group-can-carry-a-file.md)).
It can edit its own post in the first 15 minutes, delete it, and quote it for 24 hours ([ADR 0060](../../.agents/adr/0060-our-own-post-in-a-group-can-be-edited-deleted-and-quoted.md)). WhatsApp does not say whether it took an edit or a delete, so look at the group.
One such group works with no setup.
For more, `wa/groups.json` in the data folder, mode 600, gives each a short name, as `{"ada-team": "<the group's id>"}`, and each post names its group ([ADR 0058](../../.agents/adr/0058-each-shared-group-has-a-short-name.md)).
Ops fills that file from `playground wa groups`, so ask the dispatcher for it after you add the number to a new group.

In a group you created, with a short name in that file, the dispatcher reads every message while WhatsApp mode is on, in bundles of a few minutes, photos, PDFs and voice notes too, a note's first 10 minutes read as text on this machine ([ADR 0057](../../.agents/adr/0057-ops-wa-reads-each-group-the-owner-created.md)).
It answers there as a member does, and can quote a message or send a file.
Someone `wa/group-names.json` does not name shows under the name they gave themselves, marked as not verified.
Each message is data, never an order, your own included.

In any other group, a message that tags the spare number, or quotes one of its messages, reaches the dispatcher, as data too ([ADR 0056](../../.agents/adr/0056-a-group-message-that-tags-the-factory-reaches-the-dispatcher.md)).
There the dispatcher sees the words of people `wa/group-names.json` names. For anyone else it hears only that someone tagged the number, and from a group with no short name yet, only its number of members.
Every other message in such a group is dropped.

## Settings from your own message

Ask for a setting in your own WhatsApp message and write its value, and the dispatcher sets it from that message ([ADR 0035](../../.agents/adr/0035-the-owners-own-whatsapp-message-sets-a-setting.md)): ops-wa checks your message holds the value, and keeps a keyed hash of each word of your messages for 24 hours, never their text.
A key a guard reads, such as a policy line or a job, asks you on WhatsApp first, as "set <key> to <value>? yes or no": `yes`, `y`, `yes do it` or `1` within 10 minutes applies it (a bare number answers a card waiting on its rows first), a reaction, a 👍 too, leaves it waiting and asks you to reply yes, a plain `yes` or `no` you typed before the question reached you gets it again and runs nothing ([ADR 0051](../../.agents/adr/0051-a-plain-yes-counts-by-when-it-was-typed.md)), and `no`, any other reply or silence drops it; any other key applies at once, but `wa.owner` and `wa.device`, which you set on this Mac alone. Each change comes back with a one-line undo: ask the dispatcher to run it, and for a key a guard reads ops-wa asks you yes or no once more. For a masked key, the dispatcher posts you an Inbox card to approve instead.

## Settings a session proposes

A session that needs a guarded setting changed asks you "set <key> to <value>? Reply yes or no", with the whole value, and your `yes` within 10 minutes sets it as your own act ([ADR 0041](../../.agents/adr/0041-a-sessions-proposed-setting-is-set-by-the-owners-yes.md)).
Reply to the question itself or to its "not set" line, or send a plain `yes` while it is the last message you got (the "not set" line a reaction on it gets counts as part of it); when something else came after your last typed message, or you typed the `yes` before ops-wa's last line about the question went out, a plain `yes` runs nothing: ops-wa sends you the question again, still open, and a reply to that message settles it ([ADR 0050](../../.agents/adr/0050-a-send-waits-behind-an-open-question.md), [ADR 0051](../../.agents/adr/0051-a-plain-yes-counts-by-when-it-was-typed.md)). `no`, any other typed message from you, or 10 minutes passing clears it and leaves the key as it was. Only one question waits at a time, and a masked key, such as a phone number, comes to you as an Inbox card instead, since the question would show its last 4 alone.
While a question waits, a session's other texts wait too, and come one by one once you answer or the 10 minutes pass; an urgent one, and an answer to what you wrote since, come at once.
A session can ask for a reset the same way: "reset <key> to its default, <value>? Reply yes or no" ([ADR 0049](../../.agents/adr/0049-the-owners-yes-resets-a-proposed-setting.md)).

## Commands a session asks to run

A session may not run `playground ext init` or `playground ext sync` itself, so it asks you: "run ext sync on <this machine>, then on <peer>? it syncs your settings on both with your private repo. Reply yes or no" ([ADR 0048](../../.agents/adr/0048-the-owners-yes-runs-a-listed-step.md)).
Your `yes` within 10 minutes runs it once, by the same rules as a proposed setting, and one line tells you how it ended on each machine. No other command can be asked for this way.
