import { checkQueueHints } from "@/lib/dashboard/queue-hints"

const { message, ok } = await checkQueueHints(Bun.which("claude"))
console.log(message)
process.exit(ok ? 0 : 1)
