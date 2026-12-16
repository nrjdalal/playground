Every issue you close, by hand or by a `Closes #N` merge on one filed outside the factory, gets a short comment, "this is fixed in #N, thank you", or a thank-you with why it closed, so the person who posted it and the maintainers know.
A silent close leaves them guessing whether the issue was fixed or dropped, and GitHub's own close on a merge tells the poster nothing.
A fixed issue's comment names what the fix changed in one line and how to get it now, such as the package's canary version on npm, and when a stable version ships, so the poster can act on it.
After a `Closes #N` merge, the session that merged posts the comment.
Issues the factory opens and closes itself are exempt, its own Playground issues and the audit-canary bot's issue, since the linked PR or the bot's own line already says it.
