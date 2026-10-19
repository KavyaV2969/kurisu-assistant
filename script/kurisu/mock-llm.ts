// Scripted OpenAI-compatible chat server for the isolated KURISU dev profile. It lets execution, permission and
// history paths run with no real provider and no credentials. Triggers are matched in the last user message:
//   MOCK:BASH            asks the shell tool to run a harmless echo
//   MOCK:WRITE <path>    asks the write tool to create <path> (an absolute path inside a disposable workspace)
//   MOCK:QUESTION        asks the user one question with two options (the question tool)
//   MOCK:CHILD           starts a subagent whose prompt is MOCK:BASH, so a permission comes from a child session
//                        (subagents are not offered the question tool)
// Anything else gets a plain text reply. A tool result is answered with a short text summary.
const port = Number(process.env.KURISU_MOCK_LLM_PORT ?? 4010)

type Message = { role: string; content?: string | { type: string; text?: string }[] | null }

type Schema = { properties?: Record<string, unknown>; required?: string[] }

type Tool = { function?: { name: string; parameters?: Schema } }

// Fills a tool's required arguments from the schema, so the script does not depend on one tool's exact shape.
const fill = (schema: Schema | undefined, values: { command?: string; path?: string; content?: string }) =>
  Object.fromEntries(
    (schema?.required ?? Object.keys(schema?.properties ?? {})).map((key) => {
      const name = key.toLowerCase()
      if (name.includes("path") || name === "file") return [key, values.path]
      if (name.includes("content") || name === "text") return [key, values.content]
      if (name.includes("command") || name === "script") return [key, values.command]
      return [key, "kurisu mock"]
    }),
  )

const text = (message: Message | undefined) => {
  const content = message?.content
  if (typeof content === "string") return content
  return (content ?? []).map((part) => part.text ?? "").join("")
}

const reply = (body: { messages: Message[]; tools?: Tool[] }) => {
  const last = body.messages.at(-1)
  if (last?.role === "tool") return { text: `Mock: the tool finished. Result: ${text(last).slice(0, 160)}` }

  const user = text([...body.messages].reverse().find((message) => message.role === "user"))
  const names = (body.tools ?? []).map((tool) => tool.function?.name ?? "")
  const find = (name: string) => names.find((candidate) => candidate === name || candidate.endsWith(name))

  const schemaOf = (name: string) => body.tools?.find((tool) => tool.function?.name === name)?.function?.parameters

  if (user.includes("MOCK:BASH")) {
    const name = find("shell") ?? find("bash")
    if (name) return { tool: { name, args: fill(schemaOf(name), { command: "echo kurisu-mock-ok" }) } }
  }

  const write = user.match(/MOCK:WRITE\s+(\S+)/)
  if (write) {
    const name = find("write")
    if (name) return { tool: { name, args: fill(schemaOf(name), { path: write[1], content: "kurisu mock write\n" }) } }
  }

  if (user.includes("MOCK:QUESTION")) {
    const name = find("question")
    const options = [
      { label: "main", description: "Work on the main branch" },
      { label: "dev", description: "Work on the dev branch" },
    ]

    if (name) return { tool: { name, args: { questions: [{ question: "Which branch should I use?", header: "Branch", options }] } } }
  }

  if (user.includes("MOCK:CHILD")) {
    const name = find("subagent")

    if (name) return { tool: { name, args: { agent: "general", description: "Run a shell command", prompt: "MOCK:BASH" } } }
  }

  return { text: `Mock reply. Offered tools: ${names.join(", ") || "none"}` }
}

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({
    id: "mock",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "scripted",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`

Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/models"))
      return Response.json({ object: "list", data: [{ id: "scripted", object: "model" }] })
    if (!url.pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 })

    const body = (await request.json()) as { messages: Message[]; tools?: Tool[]; stream?: boolean }
    const answer = reply(body)
    console.log(`[mock-llm] ${new Date().toISOString()} ${answer.tool ? `tool_call ${answer.tool.name}` : "text"}`)
    const call = answer.tool && {
      id: `call_${Date.now()}`,
      type: "function",
      function: { name: answer.tool.name, arguments: JSON.stringify(answer.tool.args) },
    }

    if (body.stream === false)
      return Response.json({
        id: "mock",
        object: "chat.completion",
        model: "scripted",
        choices: [
          {
            index: 0,
            finish_reason: call ? "tool_calls" : "stop",
            message: { role: "assistant", content: call ? null : answer.text, ...(call ? { tool_calls: [call] } : {}) },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })

    const parts = call
      ? [
          chunk({ role: "assistant", tool_calls: [{ index: 0, ...call, function: { ...call.function } }] }),
          chunk({}, "tool_calls"),
        ]
      : [chunk({ role: "assistant", content: answer.text }), chunk({}, "stop")]

    return new Response([...parts, "data: [DONE]\n\n"].join(""), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    })
  },
})

console.log(`[mock-llm] listening on http://127.0.0.1:${port}/v1`)
