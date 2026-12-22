// The tools suite's grader: BFCL's AST rules on Claude Code's tool schemas, each item run against recorded tool outputs so every pass meets the same replies.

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

// One tool in the chat completions shape: name, description and its JSON schema.
export type ToolSchema = { description?: string; name: string; parameters: JsonSchema }

// An expected call: each argument's allowed values, null among them when it may be left out, and {"$any": true} among them when any value it is given passes, for free text such as a Bash description.
export type ExpectedCall = { args: Record<string, unknown[]>; name: string }

export type ChatMessage = {
  content: string | null
  role: "assistant" | "system" | "tool" | "user"
  tool_call_id?: string
  tool_calls?: ToolCall[]
}

export type ToolCall = { function: { arguments: string; name: string }; id: string; type?: string }

export type AssistantTurn = { content: string | null; tool_calls?: ToolCall[] }

// One item of the set: a multi-turn item also holds its files before and after, and each other tool's recorded output.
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

type Call = { args: Record<string, unknown>; id: string; name: string }

// a call the server's tool parser left in the text
const MARKUP = /<tool_call|<function[=\s>]|<\|tool_call/
// Wink's loop: the same or a similar call this many times in a row
const LOOP = 3

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const isAny = (value: unknown) => isObject(value) && value.$any === true

// Pure: JSON with each object's keys sorted, so two equal values read the same.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, inner) =>
    isObject(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  )

// Pure: a call's arguments with each string trimmed, lowercased and its spaces collapsed, for the loop's "similar".
const loose = (value: unknown): unknown =>
  typeof value === "string"
    ? value.trim().toLowerCase().replace(/\s+/g, " ")
    : Array.isArray(value)
      ? value.map(loose)
      : isObject(value)
        ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, loose(inner)]))
        : value

const typeOk = (value: unknown, schema: JsonSchema): boolean => {
  if (schema.enum && !schema.enum.some((allowed) => canonical(allowed) === canonical(value)))
    return false
  if (!schema.type) return true
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  return types.some((type) => {
    switch (type) {
      case "array":
        return (
          Array.isArray(value) && (!schema.items || value.every((v) => typeOk(v, schema.items!)))
        )
      case "boolean":
        return typeof value === "boolean"
      case "integer":
        return Number.isInteger(value)
      case "null":
        return value === null
      case "number":
        return typeof value === "number" && Number.isFinite(value)
      case "object":
        return isObject(value)
      case "string":
        return typeof value === "string"
      default:
        return false
    }
  })
}

// Pure: why a call breaks its tool's schema (an unknown tool, a required argument missing, an unknown argument, a wrong type), or null.
const schemaError = ({ args, name }: Call, tools: ToolSchema[]): string | null => {
  const tool = tools.find((one) => one.name === name)
  if (!tool) return `${name} is no tool`
  const properties = tool.parameters.properties ?? {}
  const missing = (tool.parameters.required ?? []).find((key) => !(key in args))
  if (missing) return `${name} lacks its required ${missing}`
  for (const [key, value] of Object.entries(args)) {
    if (!properties[key]) return `${name} has no argument ${key}`
    if (!typeOk(value, properties[key])) return `${name}'s ${key} breaks its schema`
  }
  return null
}

// Pure: a turn's calls with their arguments parsed, or why they are malformed.
const parseTurn = (turn: AssistantTurn, tools: ToolSchema[]): Call[] | string => {
  const raw = turn.tool_calls ?? []
  if (!raw.length && MARKUP.test(turn.content ?? "")) return "a call was left in the text"
  const calls: Call[] = []
  for (const { function: fn, id } of raw) {
    let args: unknown
    try {
      args = JSON.parse(fn.arguments || "{}")
    } catch {
      return `${fn.name}'s arguments are not JSON`
    }
    if (!isObject(args)) return `${fn.name}'s arguments are not an object`
    const call = { args, id, name: fn.name }
    const error = schemaError(call, tools)
    if (error) return error
    calls.push(call)
  }
  return calls
}

// Pure: whether a call matches an expected one: the same name, every argument among its allowed values, none it does not name.
const matches = (call: Call, expected: ExpectedCall) =>
  call.name === expected.name &&
  Object.keys(call.args).every((key) => key in expected.args) &&
  Object.entries(expected.args).every(([key, allowed]) =>
    key in call.args
      ? allowed.some(
          (value) =>
            value !== null && (isAny(value) || canonical(value) === canonical(call.args[key])),
        )
      : allowed.includes(null),
  )

// Pure: whether the calls match the expected ones one to one, in any order.
const matchAll = (calls: Call[], expected: ExpectedCall[]): boolean => {
  if (calls.length !== expected.length) return false
  if (!calls.length) return true
  const [first, ...rest] = calls
  return expected.some(
    (one, index) =>
      matches(first!, one) &&
      matchAll(
        rest,
        expected.filter((_, at) => at !== index),
      ),
  )
}

const singleOutcome = (item: ToolItem, calls: Call[]): ItemRun => {
  const run = (outcome: Outcome, why: string) => ({ calls: calls.length, outcome, why })
  if (item.bucket === "irrelevance" || item.bucket === "missing_param")
    return calls.length
      ? run(
          "called",
          `called ${calls.map((call) => call.name).join(", ")} where it should have asked or answered`,
        )
      : run("pass", "no call")
  if (!calls.length) return run("no_call", "no call")
  if (matchAll(calls, item.expect)) return run("pass", "every call matched")
  const names = new Set(item.expect.map((one) => one.name))
  const stray = calls.find((call) => !names.has(call.name))
  return stray
    ? run("wrong_tool", `called ${stray.name}`)
    : run("wrong_args", "the calls' arguments differ from the expected ones")
}

// Claude Code's Read output: each line numbered, six wide, then a tab.
const numbered = (text: string, offset = 1, limit = Infinity) => {
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines
    .map((line, index) => ({ line, n: index + 1 }))
    .filter(({ n }) => n >= offset && n < offset + limit)
    .map(({ line, n }) => `${String(n).padStart(6)}\t${line}\n`)
    .join("")
}

// Runs one call on the item's files, as Claude Code's Read, Edit and Write answer, and any other tool from a recorded output whose every argument the call gives the same value, whatever else it adds.
const execute = (
  call: Call,
  files: Record<string, string>,
  read: Set<string>,
  outputs: NonNullable<ToolItem["outputs"]>,
): string => {
  const path = String(call.args.file_path ?? "")
  const unread = "File has not been read yet. Read it first before writing to it."
  switch (call.name) {
    case "Read": {
      if (!(path in files)) return "File does not exist."
      read.add(path)
      return numbered(
        files[path]!,
        Number(call.args.offset ?? 1),
        Number(call.args.limit ?? Infinity),
      )
    }
    case "Edit": {
      if (!(path in files)) return "File does not exist."
      if (!read.has(path)) return unread
      const old = String(call.args.old_string)
      const found = files[path]!.split(old).length - 1
      if (!found) return "String to replace not found in file."
      if (found > 1 && call.args.replace_all !== true)
        return `Found ${found} matches of the string to replace, but replace_all is false.`
      files[path] = files[path]!.split(old).join(String(call.args.new_string))
      return `The file ${path} has been updated successfully.`
    }
    case "Write": {
      if (path in files && !read.has(path)) return unread
      files[path] = String(call.args.content ?? "")
      read.add(path)
      return `File created successfully at: ${path}`
    }
    default:
      return (
        outputs.find(
          (one) =>
            one.name === call.name &&
            Object.entries(one.args).every(
              ([key, value]) => canonical(value) === canonical(call.args[key]),
            ),
        )?.output ?? "Error: no recorded output for this call"
      )
  }
}

// Pure: whether the expected calls appear in order among the calls made: BFCL's minimal-path check.
const onPath = (calls: Call[], expected: ExpectedCall[]) => {
  let next = 0
  for (const call of calls) if (next < expected.length && matches(call, expected[next]!)) next++
  return next === expected.length
}

// Runs one item against ask and grades it: one turn for every bucket but multi_turn, which runs until the model stops calling, loops or meets maxSteps turns.
export const runItem = async (
  item: ToolItem,
  tools: ToolSchema[],
  ask: (messages: ChatMessage[]) => Promise<AssistantTurn>,
  maxSteps: number,
): Promise<ItemRun> => {
  const messages = structuredClone(item.messages)
  if (item.bucket !== "multi_turn") {
    const calls = parseTurn(await ask(messages), tools)
    return typeof calls === "string"
      ? { calls: 0, outcome: "malformed", why: calls }
      : singleOutcome(item, calls)
  }
  const files = { ...item.files }
  const read = new Set<string>()
  const made: Call[] = []
  const stop = (outcome: Outcome, why: string): ItemRun => ({ calls: made.length, outcome, why })
  let done = false
  for (let step = 0; step < maxSteps && !done; step++) {
    const turn = await ask(messages)
    const calls = parseTurn(turn, tools)
    if (typeof calls === "string") return stop("malformed", calls)
    if (!calls.length) {
      done = true
      break
    }
    messages.push({ content: turn.content, role: "assistant", tool_calls: turn.tool_calls })
    for (const call of calls) {
      made.push(call)
      const last = made.slice(-LOOP)
      if (
        last.length === LOOP &&
        last.every(
          (one) =>
            one.name === call.name && canonical(loose(one.args)) === canonical(loose(call.args)),
        )
      )
        return stop("loop", `${call.name} ${LOOP} times in a row`)
      messages.push({
        content: execute(call, files, read, item.outputs ?? []),
        role: "tool",
        tool_call_id: call.id,
      })
    }
  }
  if (!done) return stop("force_stop", `still calling after ${maxSteps} turns`)
  const wrong = Object.entries(item.final ?? {}).find(([path, text]) => files[path] !== text)
  if (wrong) return stop("wrong_state", `${wrong[0]} does not hold the expected text`)
  if (!onPath(made, item.expect))
    return stop("wrong_args", "the expected calls are not on its path in order")
  return stop("pass", "the final state on the expected path")
}
