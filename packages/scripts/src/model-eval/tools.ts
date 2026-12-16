export type Bucket =
  | "irrelevance"
  | "missing_param"
  | "multi_turn"
  | "multiple"
  | "parallel"
  | "simple"

export type JsonSchema = {
  enum?: unknown[]
  items?: JsonSchema
  properties?: Record<string, JsonSchema>
  required?: string[]
  type?: string | string[]
}

export type ToolSchema = { description?: string; name: string; parameters: JsonSchema }

export type ExpectedCall = { args: Record<string, unknown[]>; name: string }

export type ChatMessage = {
  content: string | null
  role: "assistant" | "system" | "tool" | "user"
  tool_call_id?: string
  tool_calls?: ToolCall[]
}

export type ToolCall = { function: { arguments: string; name: string }; id: string; type?: string }

export type AssistantTurn = { content: string | null; tool_calls?: ToolCall[] }

export type ToolItem = {
  bucket: Bucket
  expect: ExpectedCall[]
  files?: Record<string, string>
  final?: Record<string, string>
  id: string
  messages: ChatMessage[]
  outputs?: { args: Record<string, unknown>; name: string; output: string }[]
}

export type Outcome =
  | "called"
  | "force_stop"
  | "loop"
  | "malformed"
  | "no_call"
  | "pass"
  | "wrong_args"
  | "wrong_state"
  | "wrong_tool"

export type ItemRun = { calls: number; outcome: Outcome; why: string }

export const runItem = async (
  item: ToolItem,
  tools: ToolSchema[],
  ask: (messages: ChatMessage[]) => Promise<AssistantTurn>,
  maxSteps: number,
): Promise<ItemRun> => {
  throw new Error(`runItem not built: ${item.id} ${tools.length} ${typeof ask} ${maxSteps}`)
}
