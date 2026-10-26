import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { PermissionNotFoundError, ProviderNotFoundError, ServiceUnavailableError } from "@opencode/protocol/errors"
import type { Ipc, IpcImpl, IpcSpec, Persisted } from "../../sdk/core"
import { Scope } from "../../sdk/main"
import type { Scope as ScopeType } from "../../sdk/main"
import {
  AnswerInteractionRequest,
  CharacterFailure,
  AgentPreferences,
  CharacterGenerationStatus,
  CharacterProviderConfig,
  CharacterStore,
  defaultCharacterSettings,
  Dialogue,
  Kurisu,
  ReportId,
  RunId,
  SubmissionId,
  SubmissionKey,
  type CharacterMessage,
  type CharacterSettings,
  type PendingCharacterSend,
  type SubmitCharacterChatReply,
} from "../contract"
import { KurisuCompanion } from "../companion/contract"
import setup from "../main"

// Main-process code runs on the runtime's own fetch, Response and AbortSignal, as Electron's main process does.
beforeAll(() => GlobalRegistrator.unregister())

afterAll(() => GlobalRegistrator.register())

const servers: Array<ReturnType<typeof Bun.serve>> = []

const packRoots: string[] = []

const initialCharactersDir = process.env.KURISU_CHARACTERS_DIR

afterEach(() => {
  servers.splice(0).forEach((server) => server.stop(true))
  packRoots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))

  if (initialCharactersDir === undefined) delete process.env.KURISU_CHARACTERS_DIR
  else process.env.KURISU_CHARACTERS_DIR = initialCharactersDir
})

type GeneratedBody = { readonly prompt: string; readonly model?: { readonly providerID: string; readonly id: string } }

/** A loopback OpenCode service exposing only the generate route, recording what the client actually sent. */
const standFor = (answer: (body: GeneratedBody, call: number) => Response | Promise<Response>) => {
  const requests: GeneratedBody[] = []
  // Keys the service's credential route received, by integration id.
  const keys: Array<{ readonly integration: string; readonly body: string }> = []
  // Permission and question answers the service received, as method, path and body.
  const answers: Array<{ readonly method: string; readonly path: string; readonly body: string }> = []

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (incoming) => {
      const pathname = new URL(incoming.url).pathname

      if (pathname === "/api/model") return Response.json({ location: { directory: "/w" }, data: serviceModels })

      if (pathname === "/api/model/default")
        return Response.json({ location: { directory: "/w" }, data: serviceModels[0] })

      if (pathname === "/api/project")
        return Response.json([{ canonical: process.cwd(), name: "Test project", headers: { secret: "agent-canary" } }])

      if (pathname === "/api/agent")
        return Response.json({
          data: [
            {
              id: "build",
              name: "Build",
              mode: "primary",
              hidden: false,
              request: { headers: { secret: "agent-canary" } },
            },
          ],
        })

      if (pathname === "/api/location") return Response.json({ directory: process.cwd() })

      // `openai` stores its key under its own id; `azure-openai` shares the `openai-account` integration.
      const provider = pathname.match(/^\/api\/provider\/([^/]+)$/)?.[1]

      if (provider === "openai" || provider === "azure-openai")
        return Response.json({
          location: { directory: process.cwd() },
          data: provider === "openai" ? { id: "openai" } : { id: "azure-openai", integrationID: "openai-account" },
        })

      if (provider)
        return Response.json(ProviderNotFoundError.make({ providerID: provider, message: "no such provider" }), { status: 404 })

      // `per_gone` was already answered elsewhere.
      if (pathname.includes("/permission/per_gone/"))
        return Response.json(PermissionNotFoundError.make({ requestID: "per_gone", message: "no such request" }), {
          status: 404,
        })

      if (/^\/api\/session\/[^/]+\/(permission\/[^/]+\/reply|form\/[^/]+(\/reply)?)$/.test(pathname)) {
        answers.push({ method: incoming.method, path: pathname, body: await incoming.text() })

        return new Response(null, { status: 204 })
      }

      // Integrations a key can be entered for; `anthropic` takes keys but has no provider until it is connected.
      if (pathname === "/api/integration")
        return Response.json({
          location: { directory: process.cwd() },
          data: [
            { id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [{ type: "credential" }] },
            { id: "anthropic", name: "Anthropic", methods: [{ type: "key" }], connections: [] },
            { id: "copilot", name: "Copilot", methods: [{ type: "oauth" }], connections: [] },
          ],
        })

      if (pathname === "/api/integration/anthropic" && incoming.method === "GET")
        return Response.json({ location: { directory: process.cwd() }, data: { id: "anthropic" } })

      const integration = pathname.match(/^\/api\/integration\/([^/]+)\/connect\/key$/)?.[1]

      if (integration && incoming.method === "POST") {
        keys.push({ integration, body: await incoming.text() })

        return new Response(null, { status: 204 })
      }

      if (pathname === "/api/config")
        return Response.json([{ type: "document", info: { model: "openai/gpt-6-luna", default_agent: "build" } }])

      if (pathname !== "/api/experimental/generate") return new Response("not found", { status: 404 })

      // SAFETY: the loopback test server receives the client's own request body, whose shape this test controls.
      const body = (await incoming.json()) as GeneratedBody
      requests.push(body)

      return answer(body, requests.length)
    },
  })

  servers.push(server)

  return { url: server.url.origin, requests, keys, answers }
}

/** The service's model listing, carrying provider settings the character settings must never receive. */
const serviceModels = [
  {
    id: "claude-sonnet",
    modelID: "claude-sonnet-wire",
    providerID: "anthropic",
    name: "Claude Sonnet",
    enabled: true,
    variants: [{ id: "fast", headers: { secret: "agent-canary" } }],
    headers: { authorization: "Bearer canary-model-secret" },
    settings: { apiKey: "canary-model-secret" },
  },
  { id: "gpt-6-luna", modelID: "gpt-6-luna", providerID: "openai", name: "GPT-6 Luna", enabled: true, variants: [] },
  { id: "retired", modelID: "retired", providerID: "openai", name: "Retired", enabled: false, variants: [] },
]

const generated = (text: string) =>
  new Response(JSON.stringify({ data: { text } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

const dialogue = (segments = [{ text: "hello", expression: "neutral" }]) => generated(JSON.stringify({ segments }))

const unavailable = (message: string) =>
  new Response(JSON.stringify(ServiceUnavailableError.make({ message, service: "provider" })), {
    status: 503,
    headers: { "content-type": "application/json" },
  })

type Event = { readonly name: string; readonly payload: unknown }

type RawAgentPreferences = { value: unknown }

const GenerationStatusEvent = Schema.Struct({
  requestId: Schema.String,
  status: CharacterGenerationStatus,
  revision: Schema.Number,
  reason: Schema.optional(CharacterFailure),
})

const DialogueEvent = Schema.Struct({
  requestId: Schema.String,
  conversation: Schema.String,
  revision: Schema.Number,
  pack: Schema.Struct({ id: Schema.String, version: Schema.String }),
  dialogue: Dialogue,
})

type LogEntry = { readonly level: string; readonly message: string; readonly data: unknown }

const unused = (): never => {
  throw new Error("unexpected host capability")
}

/** A temporary directory of character packs; removed with the test that created it. */
const packRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "kurisu-packs-"))
  packRoots.push(root)

  return root
}

/** Writes one data-only pack with the four prompt documents the loader expects. */
const writePack = (
  root: string,
  pack: { id: string; version?: string; name?: string },
  prompts: Partial<Record<"core" | "chat" | "live" | "final", string>> = {},
  expressions: Record<string, string> = { neutral: "expressions/neutral.png" },
  fallback = "neutral",
) => {
  mkdirSync(root, { recursive: true })
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: pack.id,
      name: pack.name ?? pack.id,
      version: pack.version ?? "1.0.0",
      expressions,
      fallbackExpression: fallback,
      prompts: { core: "core.md", chat: "chat.md", live: "live.md", final: "final.md" },
    }),
  )

  const files = {
    core: `CORE_${pack.id}`,
    chat: `CHAT_${pack.id}`,
    live: `LIVE_${pack.id}`,
    final: `FINAL_${pack.id}`,
    ...prompts,
  }

  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, `${name}.md`), text)
}

const configuration = (pack = { id: "kurisu", version: "0.1.0" }, revision = 0): CharacterProviderConfig => ({
  providerID: "luna",
  modelID: "luna-chat",
  pack,
  revision,
})

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index

  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1

  return value >>> 0
})

const crc32 = (bytes: Buffer) => {
  let crc = 0xffffffff

  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8)

  return (crc ^ 0xffffffff) >>> 0
}

const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))

  return Buffer.concat([length, body, crc])
}

/** A real, decodable RGBA PNG, so asset and renderer coverage uses valid artwork rather than a header stub. */
const png = (width = 1, height = 1) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const pixels = Buffer.alloc((width * 4 + 1) * height)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/** A file with only a PNG signature and IHDR: a plausible header, but no image data and no IEND. */
const headerOnlyPng = (width = 1, height = 1) => {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write("IHDR", 12, "ascii")
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)

  return bytes
}

/** A store as it may arrive from disk: a current envelope or JSON the loader must leave untouched. */
type ConversationSeed = CharacterStore | { readonly version: number; readonly conversations: string }

// The checked token fixes the implementation's contract; TypeScript cannot narrow the host's generic spec by itself.
function isKurisu<S extends IpcSpec>(
  token: Ipc<S>,
  _impl: IpcImpl<S>,
): _impl is IpcImpl<S> & IpcImpl<typeof Kurisu.spec> {
  const expected: IpcSpec = Kurisu.spec

  return token.spec === expected
}

/** Starts the real main entry against `standUrl` and returns the registered Ipc plus what it logged, emitted and stored. */
const start = async (
  standUrl: string,
  options: {
    readonly pack?: { readonly id: string; readonly version: string }
    readonly config?: CharacterProviderConfig
    readonly seed?: ConversationSeed
    readonly failWrites?: boolean
    readonly packaged?: boolean
    readonly memory?: unknown
    readonly failMemoryWrites?: boolean
  } = {},
) => {
  const registered = Promise.withResolvers<IpcImpl<typeof Kurisu.spec>>()
  const events: Event[] = []
  const logs: LogEntry[] = []
  const scope: ScopeType = Scope.make("kurisu-character-test", { timeout: 1_000, log: () => undefined })

  let mode: "chat" | "agent" = "chat"

  let characterConfig: CharacterProviderConfig =
    options.config ??
    ({
      providerID: "",
      modelID: "",
      pack: options.pack ?? { id: "kurisu", version: "0.1.0" },
      revision: 0,
    } satisfies CharacterProviderConfig)

  let conversations: ConversationSeed | null = options.seed ?? null
  let pendingSend: PendingCharacterSend | null = null
  let memory: unknown = options.memory ?? null
  let failMemoryWrites = options.failMemoryWrites === true
  let failWrites = options.failWrites === true
  const references = null
  let characterSettings: CharacterSettings = defaultCharacterSettings
  const agentPreferences: RawAgentPreferences = { value: null }

  await setup({
    id: "kurisu",
    add: unused,
    list: unused,
    t: unused,
    plural: unused,
    stores: {
      agentPreferences: {
        get value() {
          return agentPreferences.value
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          agentPreferences.value = value
        },
      },
      executionReferences: {
        get value() {
          return references
        },
        ready: () => true,
        update: unused,
        set: unused,
      } satisfies Persisted<unknown, unknown>,
      mode: {
        get value() {
          return mode
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          mode = value
        },
      },
      characterConfig: {
        get value() {
          return characterConfig
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          characterConfig = value
        },
      },
      characterSettings: {
        get value() {
          return characterSettings
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          characterSettings = value
        },
      },
      characterConversations: {
        get value() {
          return conversations
        },
        ready: () => true,
        update: unused,
        set: (value: CharacterStore) => {
          if (failWrites) throw new Error("disk full")
          conversations = value
        },
      } satisfies Persisted<unknown, unknown>,
      characterPendingSend: {
        get value() {
          return { send: pendingSend }
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          pendingSend = value.send
        },
      } satisfies Persisted<{ send: PendingCharacterSend | null }, { send: PendingCharacterSend | null }>,
      characterMemory: {
        get value() {
          return memory
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          if (failMemoryWrites) throw new Error("disk full")
          memory = value
        },
      } satisfies Persisted<unknown, unknown>,
      // Switched off: the companion opens no window and touches no Electron API in this test.
      companion: { value: { enabled: false, dnd: false }, ready: () => true, update: unused, set: unused },
    },
    scope,
    storage: { store: unused, remove: unused },
    log: {
      write: (level, message, data) => {
        logs.push({ level, message, data })
      },
    },
    lifecycle: { restart: unused },
    build: { version: "test", channel: "local", platform: "desktop", packaged: options.packaged === true },
    serverEndpoints: {
      get: (id) =>
        id === "sidecar" ? { id, url: standUrl, headers: { authorization: "Bearer test" }, local: true } : undefined,
    },
    windows: { get: unused, list: unused, focused: unused, on: () => () => undefined },
    embeds: { create: unused },
    surfaces: { open: unused },
    cli: { version: "test", command: [], development: true },
    provide(token, impl) {
      // The companion Ipc gets an inert provider; character tests exercise only the Kurisu contract.
      if (token.id === KurisuCompanion.id) return { changed: () => undefined, emit: () => undefined, dispose: unused }

      if (!isKurisu(token, impl)) throw new Error("unexpected IPC contract")
      const methods = impl
      registered.resolve(methods)

      return {
        changed: unused,
        emit: (name, payload) => {
          events.push({ name: String(name), payload })
        },
        dispose: unused,
      }
    },
  })

  const methods = await registered.promise

  return {
    methods,
    events,
    logs,
    scope,
    configuration: () => characterConfig,
    conversations: () => conversations,
    memory: () => memory,
    setFailWrites: (value: boolean) => {
      failWrites = value
    },
    setFailMemoryWrites: (value: boolean) => {
      failMemoryWrites = value
    },
  }
}

/** The conversation envelope this harness captured; the store tests cover its shape and migration. */
const storedConversations = (host: Awaited<ReturnType<typeof start>>): CharacterStore => {
  // SAFETY: the harness records exactly what main wrote through the real store, which validates every save.
  return host.conversations() as CharacterStore
}

const caller = (signal: AbortSignal = new AbortController().signal) => ({ window: 1, signal })

const key = (value: string) => Schema.decodeSync(SubmissionKey)(value)

const until = async (condition: () => boolean, ms = 2_000) => {
  const deadline = Date.now() + ms

  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time")
    await Bun.sleep(5)
  }
}

const generationEvents = (events: ReadonlyArray<Event>) =>
  events.flatMap((event) => {
    if (event.name !== "characterGenerationChanged") return []
    const decoded = Schema.decodeUnknownOption(GenerationStatusEvent)(event.payload)

    return Option.isSome(decoded) ? [decoded.value] : []
  })

const dialogueEvents = (events: ReadonlyArray<Event>) =>
  events.flatMap((event) => {
    if (event.name !== "characterDialogue") return []
    const decoded = Schema.decodeUnknownOption(DialogueEvent)(event.payload)

    return Option.isSome(decoded) ? [decoded.value] : []
  })

const settleEvent = (events: ReadonlyArray<Event>, status: CharacterGenerationStatus) =>
  generationEvents(events).find((event) => event.status === status)

const reservation = (reply: SubmitCharacterChatReply) => {
  if (reply.result !== "accepted" && reply.result !== "joined") throw new Error("expected a reservation")

  return reply
}

const message = (text: string, requestId = "ccr_seed"): CharacterMessage => ({
  id: `ccm_${crypto.randomUUID()}`,
  role: "user",
  createdAt: Date.now(),
  status: "complete",
  text,
  requestId,
})

const pendingExchange = (requestId: string, requestKey: string, text: string, config: CharacterProviderConfig) => ({
  user: {
    id: `ccm_${crypto.randomUUID()}`,
    role: "user" as const,
    createdAt: Date.now(),
    status: "complete" as const,
    text,
    requestId,
    requestKey: key(requestKey),
    config,
  },
  character: {
    id: `ccm_${crypto.randomUUID()}`,
    role: "character" as const,
    createdAt: Date.now(),
    status: "pending" as const,
    requestId,
  },
})

describe("character chat boundary", () => {
  test("Agent settings reject stale revisions and invalid folders before service access", async () => {
    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    const preferences = Schema.decodeUnknownSync(AgentPreferences)({ target: "continue", permissions: "ask", revision: 0, workspace: "relative" })

    expect(await host.methods.setAgentPreferences(preferences, caller())).toEqual({ result: "rejected", reason: "invalid-workspace" })
    expect(await host.methods.setAgentPreferences({ ...preferences, revision: 1 }, caller())).toEqual({ result: "rejected", reason: "stale-revision" })
    expect(await host.methods.listAgentChoices({ workspace: "relative" }, caller())).toEqual({ result: "rejected", reason: "invalid-workspace" })
    expect(stand.requests).toHaveLength(0)
    await host.scope.close()
  })

  test("Agent preferences cross main with revision checks, safe choices and workspace validation", async () => {
    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    const initial = await host.methods.getAgentPreferences(undefined, caller())
    expect(initial).toEqual({ target: "continue", permissions: "ask", revision: 0 })
    const listed = await host.methods.listAgentChoices({ workspace: process.cwd() }, caller())
    expect(listed.result).toBe("listed")
    expect(JSON.stringify(listed)).not.toContain("canary")
    expect(JSON.stringify(listed)).not.toContain("headers")

    if (listed.result !== "listed") throw new Error("Expected choices")
    expect(listed.choices.models.map((model) => model.id)).toEqual(["claude-sonnet", "gpt-6-luna"])

    const preferences = Schema.decodeUnknownSync(AgentPreferences)({
      ...initial,
      workspace: process.cwd(),
      agent: "build",
      model: { providerID: "anthropic", id: "claude-sonnet", variant: "fast" },
    })

    expect(await host.methods.setAgentPreferences(preferences, caller())).toMatchObject({
      result: "saved",
      preferences: { revision: 1 },
    })
    expect(await host.methods.getAgentPreferences(undefined, caller())).toMatchObject({
      revision: 1,
      workspace: process.cwd(),
    })
    expect(host.events.find((event) => event.name === "agentPreferencesChanged")?.payload).toEqual({ revision: 1 })
    expect(await host.methods.setAgentPreferences(preferences, caller())).toEqual({
      result: "rejected",
      reason: "stale-revision",
    })
    expect(
      await host.methods.setAgentPreferences({ ...preferences, revision: 1, workspace: "relative" }, caller()),
    ).toEqual({ result: "rejected", reason: "invalid-workspace" })
    expect(
      await host.methods.setAgentPreferences(
        {
          ...preferences,
          revision: 1,
          model: Schema.decodeUnknownSync(AgentPreferences)({
            ...preferences,
            model: { providerID: "anthropic", id: "missing" },
          }).model,
        },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "invalid-model" })
    await host.scope.close()
  })

  test("reserves once, validates JSON, persists stable segment ids and reports derived capabilities", async () => {
    const packs = packRoot()
    writePack(
      join(packs, "alpha"),
      { id: "alpha" },
      {},
      { neutral: "expressions/neutral.png", smile: "expressions/smile.png" },
    )
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() =>
      dialogue([
        { text: " hello ", expression: "smile" },
        { text: "again", expression: "unknown" },
      ]),
    )

    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await host.methods.selectCharacterPack({ id: "alpha" }, caller())

    const reply = await host.methods.submitCharacterChat({ requestKey: key("chat-1"), text: "hi" }, caller())

    expect(reply).toMatchObject({
      result: "accepted",
      revision: 2,
    })

    if (reply.result !== "accepted") throw new Error("expected an accepted reservation")
    const conversation = reply.conversation

    await until(() => settleEvent(host.events, "ready") !== undefined)

    const requestId = generationEvents(host.events)[0]?.requestId
    const event = dialogueEvents(host.events)[0]

    expect(event).toMatchObject({
      requestId,
      conversation,
      revision: 2,
      pack: { id: "alpha", version: "1.0.0" },
      dialogue: {
        segments: [
          { id: `${requestId}_1`, text: "hello", expression: "smile" },
          { id: `${requestId}_2`, text: "again", expression: "neutral" },
        ],
      },
    })

    const stored = storedConversations(host)

    expect(stored.version).toBe(2)
    expect(stored.conversations[0]?.messages).toMatchObject([
      { role: "user", text: "hi", requestKey: "chat-1", requestId },
      {
        role: "character",
        status: "complete",
        requestId,
        config: { providerID: "luna", modelID: "luna-chat", pack: { id: "alpha", version: "1.0.0" }, revision: 2 },
        segments: [
          { id: `${requestId}_1`, text: "hello", expression: "smile" },
          { id: `${requestId}_2`, text: "again", expression: "neutral" },
        ],
      },
    ])

    const page = await host.methods.getCharacterConversation({ conversation }, caller())

    expect(page).toMatchObject({ result: "available", page: { messages: stored.conversations[0]?.messages } })
    expect(await host.methods.getCharacterCapabilities(undefined, caller())).toEqual({
      structuredOutput: "unavailable",
      usageAccounting: "unavailable",
      outputTokenLimit: "unavailable",
      cancellation: "verified",
      toolsExposed: "unknown",
    })

    const prompt = stand.requests[0]?.prompt ?? ""
    expect(prompt).toContain("## Response format")
    expect(prompt).toContain('"message":"hi"')
    expect(prompt).toContain("Allowed expressions: neutral, smile")
    expect(prompt).not.toContain("User: hi")
  })

  test("simultaneous identical retries, including an omitted conversation, join one operation", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(100)

      return dialogue([{ text: "once", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const [first, second] = await Promise.all([
      host.methods.submitCharacterChat({ requestKey: key("same"), text: "hi" }, caller()),
      host.methods.submitCharacterChat({ requestKey: key("same"), text: "hi", conversation: undefined }, caller()),
    ])

    expect([first.result, second.result].sort()).toEqual(["accepted", "joined"])
    expect(reservation(first).requestId).toBe(reservation(second).requestId)

    await until(() => settleEvent(host.events, "ready") !== undefined)

    const stored = storedConversations(host)

    expect(stand.requests).toHaveLength(1)
    expect(stored.conversations).toHaveLength(1)
    expect(stored.conversations[0]?.messages.filter((item) => item.role === "user")).toHaveLength(1)
  })

  test("a completed retry returns the original outcome while changed identity is a conflict", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue([{ text: "done", expression: "neutral" }]))
    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const first = await host.methods.submitCharacterChat({ requestKey: key("retry"), text: "hi" }, caller())
    const conversation = reservation(first).conversation
    await until(() => settleEvent(host.events, "ready") !== undefined)

    expect(await host.methods.submitCharacterChat({ requestKey: key("retry"), text: "hi" }, caller())).toMatchObject({
      result: "settled",
      conversation,
      status: "complete",
    })
    expect(
      await host.methods.submitCharacterChat({ requestKey: key("retry"), text: "changed", conversation }, caller()),
    ).toEqual({ result: "rejected", reason: "request-conflict" })

    const created = await host.methods.createCharacterConversation({ title: "Other" }, caller())

    if (created.result !== "created") throw new Error("expected a created conversation")

    expect(
      await host.methods.submitCharacterChat(
        { requestKey: key("retry"), text: "hi", conversation: created.conversation },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "request-conflict" })

    await host.methods.setCharacterConfig({ providerID: "mika", modelID: "mika-chat" }, caller())

    expect(await host.methods.submitCharacterChat({ requestKey: key("retry"), text: "hi" }, caller())).toEqual({
      result: "rejected",
      reason: "request-conflict",
    })
    expect(stand.requests).toHaveLength(1)
  })

  test("an invalid response gets one repair, and a second failure is never published", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const repaired = standFor((_body, call) =>
      call === 1 ? generated("not json") : dialogue([{ text: "fixed", expression: "neutral" }]),
    )

    const host = await start(repaired.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await host.methods.submitCharacterChat({ requestKey: key("repair"), text: "hi" }, caller())
    await until(() => settleEvent(host.events, "ready") !== undefined)

    expect(repaired.requests).toHaveLength(2)
    expect(repaired.requests[1]?.prompt).toContain("The previous response did not satisfy")

    const failed = standFor(() => generated("still not json"))
    const second = await start(failed.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await second.methods.submitCharacterChat({ requestKey: key("repair"), text: "hi" }, caller())
    await until(() => settleEvent(second.events, "failed") !== undefined)

    expect(failed.requests).toHaveLength(2)
    expect(settleEvent(second.events, "failed")?.reason).toBe("invalid-output")
    expect(dialogueEvents(second.events)).toEqual([])
    expect(storedConversations(second).conversations[0]?.messages.at(-1)).toMatchObject({
      role: "character",
      status: "failed",
      reason: "invalid-output",
    })
  })

  test("a repair prompt does not echo the malformed response", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const canary = "CANARY_MALFORMED_7f3a"
    const stand = standFor((_body, call) => (call === 1 ? generated(canary) : dialogue()))
    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await host.methods.submitCharacterChat({ requestKey: key("canary"), text: "hi" }, caller())
    await until(() => settleEvent(host.events, "ready") !== undefined)

    expect(stand.requests[1]?.prompt).not.toContain(canary)
  })

  test("cancellation settles cancelled, aborts the request and a retry never sends again", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(500)

      return dialogue([{ text: "late", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const cancelReply = await host.methods.submitCharacterChat({ requestKey: key("cancel"), text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    const requestId = reservation(cancelReply).requestId
    await host.methods.cancelCharacterGeneration({ requestId }, caller())
    await until(() => settleEvent(host.events, "cancelled") !== undefined)

    expect(await host.methods.submitCharacterChat({ requestKey: key("cancel"), text: "hi" }, caller())).toMatchObject({
      result: "settled",
      status: "cancelled",
    })

    expect(stand.requests).toHaveLength(1)
    expect(dialogueEvents(host.events)).toEqual([])
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({
      status: "cancelled",
      reason: "cancelled",
    })
  })

  test("a configuration change discards a late reply without publishing it", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(200)

      return dialogue([{ text: "late", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await host.methods.submitCharacterChat({ requestKey: key("stale"), text: "hi" }, caller())
    await until(() => stand.requests.length === 1)
    await host.methods.setCharacterConfig({ providerID: "mika", modelID: "mika-chat" }, caller())
    await until(() => settleEvent(host.events, "cancelled") !== undefined)

    expect(host.configuration().revision).toBe(1)
    expect(dialogueEvents(host.events)).toEqual([])
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({
      status: "cancelled",
    })
  })

  test("a durable pending admission is preserved until an explicit retry or discard", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs
    const stand = standFor(() => dialogue())
    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const first = await host.methods.beginCharacterSend({ text: "hi" }, caller())

    if (first.result !== "prepared") throw new Error("expected a prepared admission")
    expect(first.send.text).toBe("hi")

    // A second normal send never replaces the unresolved key, even with different text.
    expect(await host.methods.beginCharacterSend({ text: "different" }, caller())).toMatchObject({
      result: "pending",
      send: { requestKey: first.send.requestKey, text: "hi", conversation: first.send.conversation },
    })
    expect(await host.methods.getCharacterPendingSend(undefined, caller())).toMatchObject({
      requestKey: first.send.requestKey,
    })

    expect(
      await host.methods.submitCharacterChat(
        { requestKey: first.send.requestKey, text: first.send.text, conversation: first.send.conversation },
        caller(),
      ),
    ).toMatchObject({ result: "accepted" })
    await until(() => settleEvent(host.events, "ready") !== undefined)

    // A definitive reply does not clear main's record by itself: if that reply is lost, the renderer recovers this key.
    expect(await host.methods.getCharacterPendingSend(undefined, caller())).toMatchObject({
      requestKey: first.send.requestKey,
    })
    await host.methods.confirmCharacterSend({ requestKey: first.send.requestKey }, caller())
    expect(await host.methods.getCharacterPendingSend(undefined, caller())).toBeNull()

    const second = await host.methods.beginCharacterSend({ text: "again" }, caller())

    if (second.result !== "prepared") throw new Error("expected a later admission")
    expect(second.send.requestKey).not.toBe(first.send.requestKey)
    await host.methods.abandonCharacterSend({ requestKey: second.send.requestKey }, caller())
    expect(await host.methods.getCharacterPendingSend(undefined, caller())).toBeNull()

    // Deleting the conversation a pending admission targets clears it too, so it can never block later sends.
    const third = await host.methods.beginCharacterSend({ text: "delete me" }, caller())

    if (third.result !== "prepared") throw new Error("expected a deletable admission")
    expect(
      await host.methods.deleteCharacterConversation({ conversation: third.send.conversation ?? "" }, caller()),
    ).toEqual({ result: "deleted" })
    expect(await host.methods.getCharacterPendingSend(undefined, caller())).toBeNull()
    expect(stand.requests).toHaveLength(1)
  })

  test("a pending request from a previous process becomes interrupted and is never re-sent", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const config = configuration({ id: "alpha", version: "1.0.0" })
    const exchange = pendingExchange("ccr_seed", "seed", "hello", config)

    const seed: CharacterStore = {
      version: 2,
      activeConversationId: "ccv_seed",
      conversations: [{ id: "ccv_seed", messages: [exchange.user, exchange.character], updatedAt: 1 }],
    }

    const stand = standFor(() => dialogue())
    const host = await start(stand.url, { config, seed })

    expect(await host.methods.getCharacterConversation({ conversation: "ccv_seed" }, caller())).toMatchObject({
      result: "available",
      page: { messages: [{}, { status: "interrupted", reason: "interrupted" }] },
    })

    expect(await host.methods.submitCharacterChat({ requestKey: key("seed"), text: "hello" }, caller())).toMatchObject({
      result: "settled",
      status: "interrupted",
    })
    expect(stand.requests).toEqual([])
  })

  test("an omitted conversation creates one, an explicit unknown one is rejected, and one conversation is busy", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(200)

      return dialogue()
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    expect(
      await host.methods.submitCharacterChat(
        { requestKey: key("missing"), text: "hi", conversation: "ccv_missing" },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "unknown-conversation" })

    const first = await host.methods.submitCharacterChat({ requestKey: key("one"), text: "hi" }, caller())
    const conversation = reservation(first).conversation
    await until(() => stand.requests.length === 1)

    expect(
      await host.methods.submitCharacterChat({ requestKey: key("two"), text: "again", conversation }, caller()),
    ).toEqual({
      result: "rejected",
      reason: "busy",
    })
    expect(stand.requests).toHaveLength(1)
  })

  test("a window leaving never cancels the main-owned request", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(50)

      return dialogue()
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })
    const gone = new AbortController()
    gone.abort()

    await host.methods.submitCharacterChat({ requestKey: key("window"), text: "hi" }, caller(gone.signal))
    await until(() => settleEvent(host.events, "ready") !== undefined)

    expect(dialogueEvents(host.events)).toHaveLength(1)
  })

  test("deleting a conversation cancels its request and releases the selection", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(500)

      return dialogue()
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const reply = await host.methods.submitCharacterChat({ requestKey: key("delete"), text: "hi" }, caller())
    const conversation = reservation(reply).conversation
    await until(() => stand.requests.length === 1)

    expect(await host.methods.deleteCharacterConversation({ conversation }, caller())).toEqual({ result: "deleted" })
    await until(() => settleEvent(host.events, "cancelled") !== undefined)

    expect(storedConversations(host).conversations).toEqual([])
    expect(await host.methods.listCharacterConversations(undefined, caller())).toEqual({
      result: "available",
      conversations: [],
    })
  })

  test("capacity is reserved before the provider call", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())

    const full: CharacterStore = {
      version: 2,
      conversations: Array.from({ length: 64 }, (_, index) => ({
        id: `ccv_${index}`,
        messages: [],
        updatedAt: 1,
      })),
    }

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }), seed: full })

    expect(await host.methods.submitCharacterChat({ requestKey: key("full"), text: "hi" }, caller())).toEqual({
      result: "rejected",
      reason: "history-full",
    })
    expect(stand.requests).toEqual([])

    const nearly: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          updatedAt: 1,
          messages: Array.from({ length: 255 }, (_, index) => message(`m${index}`)),
        },
      ],
    }

    const crowded = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }), seed: nearly })

    expect(
      await crowded.methods.submitCharacterChat(
        { requestKey: key("full"), text: "hi", conversation: "ccv_1" },
        caller(),
      ),
    ).toEqual({
      result: "rejected",
      reason: "history-full",
    })
  })

  test("reserves the full encoded reply before the provider call", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())

    const nearly: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          updatedAt: 1,
          messages: Array.from({ length: 31 }, (_, index) => message(`m${index}${"x".repeat(16_000)}`)),
        },
      ],
    }

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }), seed: nearly })

    expect(
      await host.methods.submitCharacterChat(
        { requestKey: key("reserve"), text: "hi", conversation: "ccv_1" },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "history-full" })
    expect(stand.requests).toEqual([])
  })

  test("a failed cancellation write is reported as storage degradation", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const held = Promise.withResolvers<void>()

    const stand = standFor(async () => {
      await held.promise

      return dialogue([{ text: "late", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const reply = await host.methods.submitCharacterChat({ requestKey: key("cancel-write"), text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    host.setFailWrites(true)
    await host.methods.cancelCharacterGeneration({ requestId: reservation(reply).requestId }, caller())
    await until(() => settleEvent(host.events, "failed") !== undefined)

    expect(settleEvent(host.events, "failed")?.reason).toBe("storage-failure")
    expect(dialogueEvents(host.events)).toEqual([])
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({ status: "pending" })

    const conversation = reservation(reply).conversation

    // Reads while writes still fail must disclose degradation and never present the ownerless record as active.
    expect(await host.methods.listCharacterConversations(undefined, caller())).toMatchObject({
      result: "available",
      degraded: "recovery-unwritten",
      conversations: [{ pending: false }],
    })
    expect(await host.methods.getCharacterConversation({ conversation }, caller())).toMatchObject({
      result: "available",
      degraded: "recovery-unwritten",
      page: { messages: [{}, { status: "interrupted", reason: "interrupted" }] },
    })
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({ status: "pending" })

    // With writes restored, listing settles the ownerless pending record instead of presenting it as in-flight.
    host.setFailWrites(false)

    expect(await host.methods.listCharacterConversations(undefined, caller())).toMatchObject({
      result: "available",
      conversations: [{ pending: false }],
    })
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({ status: "interrupted" })
    expect(await host.methods.getCharacterConversation({ conversation }, caller())).toMatchObject({
      result: "available",
      page: { messages: [{}, { status: "interrupted", reason: "interrupted" }] },
    })

    expect(
      await host.methods.submitCharacterChat({ requestKey: key("cancel-write"), text: "hi" }, caller()),
    ).toMatchObject({
      result: "settled",
      status: "interrupted",
    })
    expect(stand.requests).toHaveLength(1)

    held.resolve()
  })

  test("an unloaded owner neither writes nor publishes after the await", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const held = Promise.withResolvers<void>()

    const stand = standFor(async () => {
      await held.promise

      return dialogue([{ text: "late", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await host.methods.submitCharacterChat({ requestKey: key("unload"), text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    const writes = storedConversations(host)
    const eventsBefore = host.events.length
    await host.scope.close()
    held.resolve()
    await Bun.sleep(50)

    expect(host.events).toHaveLength(eventsBefore)
    expect(storedConversations(host)).toEqual(writes)
    expect(writes.conversations[0]?.messages.at(-1)).toMatchObject({ status: "pending" })
  })

  test("a page attributes history written before per-message configuration", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    writePack(join(packs, "beta"), { id: "beta" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const original = configuration({ id: "alpha", version: "1.0.0" })

    const seed: CharacterStore = {
      version: 2,
      activeConversationId: "ccv_1",
      conversations: [
        {
          id: "ccv_1",
          updatedAt: 2,
          messages: [
            {
              id: "m1",
              role: "user",
              createdAt: 1,
              status: "complete",
              text: "hi",
              requestId: "ccr_1",
              requestKey: key("legacy-attributes"),
              config: original,
            },
            {
              id: "m2",
              role: "character",
              createdAt: 2,
              status: "complete",
              requestId: "ccr_1",
              segments: [{ id: "s1", text: "hello", expression: "neutral" }],
            },
            {
              id: "m3",
              role: "character",
              createdAt: 3,
              status: "complete",
              segments: [{ id: "s2", text: "no source", expression: "neutral" }],
            },
          ],
        },
      ],
    }

    const host = await start(standFor(() => dialogue()).url, { seed })
    await host.methods.selectCharacterPack({ id: "beta" }, caller())

    const page = await host.methods.getCharacterConversation({ conversation: "ccv_1" }, caller())

    if (page.result !== "available") throw new Error("expected an available page")

    // The reply written by B3 without configuration names its original pack, never the newly selected one.
    expect(page.page.messages[1]?.config).toEqual(original)
    // A record with no recoverable request stays explicitly unknown.
    expect(page.page.messages[2]?.config).toBeUndefined()
  })

  test("a pack change discards a held reply and a later selection is the new revision", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    writePack(join(packs, "beta"), { id: "beta" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const held = Promise.withResolvers<void>()

    const stand = standFor(async () => {
      await held.promise

      return dialogue([{ text: "from alpha", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await host.methods.submitCharacterChat({ requestKey: key("pack-change"), text: "hi" }, caller())
    await until(() => stand.requests.length === 1)
    const selected = await host.methods.selectCharacterPack({ id: "beta" }, caller())

    expect(selected).toMatchObject({ result: "selected", config: { pack: { id: "beta" }, revision: 1 } })
    held.resolve()
    await until(() => settleEvent(host.events, "cancelled") !== undefined)

    expect(dialogueEvents(host.events)).toEqual([])
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({ status: "cancelled" })
  })

  test("cancellation during repair completes the repair but spends no third provider call", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const second = Promise.withResolvers<void>()

    const release = Promise.withResolvers<void>()

    const stand = standFor(async (_body, call) => {
      if (call === 1) return generated("not json")

      second.resolve()
      await release.promise

      return dialogue([{ text: "repaired", expression: "neutral" }])
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const reply = await host.methods.submitCharacterChat({ requestKey: key("repair-cancel"), text: "hi" }, caller())
    await second.promise
    await host.methods.cancelCharacterGeneration({ requestId: reservation(reply).requestId }, caller())
    release.resolve()
    await until(() => settleEvent(host.events, "cancelled") !== undefined)

    expect(stand.requests).toHaveLength(2)
    expect(dialogueEvents(host.events)).toEqual([])
    expect(storedConversations(host).conversations[0]?.messages.at(-1)).toMatchObject({ status: "cancelled" })
  })

  test("at most two conversations generate at once and a third is busy", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const held = Promise.withResolvers<void>()

    const stand = standFor(async () => {
      await held.promise

      return dialogue()
    })

    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const first = await host.methods.submitCharacterChat({ requestKey: key("one"), text: "hi" }, caller())
    const created = await host.methods.createCharacterConversation({ title: "second" }, caller())

    if (created.result !== "created") throw new Error("expected a created conversation")

    const second = await host.methods.submitCharacterChat(
      { requestKey: key("two"), text: "hi", conversation: created.conversation },
      caller(),
    )

    const third = await host.methods.createCharacterConversation({ title: "third" }, caller())

    if (third.result !== "created") throw new Error("expected a created conversation")

    expect(
      await host.methods.submitCharacterChat(
        { requestKey: key("three"), text: "hi", conversation: third.conversation },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "busy" })
    expect(reservation(first).conversation).not.toBe(reservation(second).conversation)
    await until(() => stand.requests.length === 2)
    expect(stand.requests).toHaveLength(2)

    held.resolve()
  })

  test("a duplicated pack id/version is ambiguous and is never selected", async () => {
    const packs = packRoot()
    writePack(join(packs, "one"), { id: "alpha" })
    writePack(join(packs, "two"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)

    expect(await host.methods.selectCharacterPack({ id: "alpha" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-ambiguous",
    })
    expect(host.configuration().revision).toBe(0)
  })

  test("a storage write failure is explicit and never reaches the provider", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }), failWrites: true })

    expect(await host.methods.submitCharacterChat({ requestKey: key("write"), text: "hi" }, caller())).toEqual({
      result: "rejected",
      reason: "storage-failure",
    })
    expect(stand.requests).toEqual([])
  })

  test("an unreadable store is explicit, preserved, and does not disable execution", async () => {
    const unreadable = { version: 99, conversations: "keep me" }
    const stand = standFor(() => dialogue())
    const host = await start(stand.url, { seed: unreadable, config: configuration() })

    expect(await host.methods.listCharacterConversations(undefined, caller())).toEqual({
      result: "rejected",
      reason: "store-unreadable",
    })
    expect(await host.methods.submitCharacterChat({ requestKey: key("unreadable"), text: "hi" }, caller())).toEqual({
      result: "rejected",
      reason: "store-unreadable",
    })
    expect(await host.methods.listRuns({}, caller())).toMatchObject({ result: "available", runs: [] })
    expect(host.conversations()).toEqual(unreadable)
  })

  test("an unavailable configured pack rejects chat before contacting the provider", async () => {
    process.env.KURISU_CHARACTERS_DIR = packRoot()

    const stand = standFor(() => dialogue())

    const host = await start(stand.url, {
      pack: { id: "missing", version: "9.9.9" },
      config: configuration({ id: "missing", version: "9.9.9" }),
    })

    expect(await host.methods.submitCharacterChat({ requestKey: key("pack"), text: "hi" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-unavailable",
    })
    expect(stand.requests).toEqual([])
    expect(host.logs[0]).toMatchObject({
      message: "kurisu character pack unavailable",
      data: { id: "missing", version: "9.9.9", kind: "missing" },
    })
  })

  test("KURISU_CHARACTERS_DIR is exclusive and the pack list reports truncation", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    const listed = await host.methods.listCharacterPacks(undefined, caller())

    expect(listed.packs.map((pack) => pack.id)).toEqual(["alpha"])
    expect(listed.packs[0]).toMatchObject({ expressions: ["neutral"], fallbackExpression: "neutral" })
    expect(listed.packs[0]?.promptReadiness).toEqual({ core: true, chat: true, live: true, final: true })
    expect(listed.packs[0]?.assetAvailability).toBe("placeholder")
    expect(listed.truncated).toBe(false)
    expect(listed.selected).toEqual({ id: "kurisu", version: "0.1.0" })
  })

  test("configuration and conversation changes publish identity-only state events", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)

    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await host.methods.selectCharacterPack({ id: "alpha" }, caller())
    const created = await host.methods.createCharacterConversation({ title: "one" }, caller())

    if (created.result !== "created") throw new Error("expected a created conversation")

    await host.methods.selectCharacterConversation({ conversation: created.conversation }, caller())
    await host.methods.deleteCharacterConversation({ conversation: created.conversation }, caller())

    expect(
      host.events.filter((event) => event.name === "characterConfigChanged").map((event) => event.payload),
    ).toMatchObject([{ revision: 1 }, { revision: 2, pack: { id: "alpha", version: "1.0.0" } }])
    expect(
      host.events.filter((event) => event.name === "characterConversationsChanged").map((event) => event.payload),
    ).toEqual([
      { reason: "created", conversation: created.conversation },
      { reason: "selected", conversation: created.conversation },
      { reason: "deleted", conversation: created.conversation },
    ])
  })

  test("a packaged build ignores the launch directory while a source run uses it", async () => {
    const base = packRoot()
    writePack(join(base, "characters", "alpha"), { id: "alpha" })
    const cwd = process.cwd()
    delete process.env.KURISU_CHARACTERS_DIR
    process.chdir(base)

    try {
      const stand = standFor(() => dialogue())
      const source = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

      expect(
        await source.methods.submitCharacterChat({ requestKey: key("source-root"), text: "hi" }, caller()),
      ).toMatchObject({ result: "accepted" })
      await until(() => settleEvent(source.events, "ready") !== undefined)

      const packaged = await start(stand.url, {
        config: configuration({ id: "alpha", version: "1.0.0" }),
        packaged: true,
      })

      expect(
        await packaged.methods.submitCharacterChat({ requestKey: key("packaged-root"), text: "hi" }, caller()),
      ).toEqual({ result: "rejected", reason: "pack-unavailable" })
    } finally {
      process.chdir(cwd)
    }
  })

  test("asset delivery is bounded to declared PNG expressions", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    mkdirSync(join(packs, "alpha", "expressions"), { recursive: true })
    writeFileSync(join(packs, "alpha", "expressions", "neutral.png"), png(2, 3))
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    const pack = { id: "alpha", version: "1.0.0" }

    expect(await host.methods.getCharacterAsset({ pack, expression: "neutral" }, caller())).toMatchObject({
      result: "available",
      mimeType: "image/png",
      width: 2,
      height: 3,
    })
    expect(await host.methods.getCharacterAsset({ pack, expression: "missing" }, caller())).toEqual({
      result: "unavailable",
      reason: "unknown-expression",
      fallbackExpression: "neutral",
    })
    expect(
      await host.methods.getCharacterAsset(
        { pack: { id: "absent", version: "1.0.0" }, expression: "neutral" },
        caller(),
      ),
    ).toEqual({
      result: "unavailable",
      reason: "pack-unavailable",
    })

    // A header with no image data is not renderable artwork, and a text file is not art at all.
    writeFileSync(join(packs, "alpha", "expressions", "neutral.png"), headerOnlyPng(2, 3))
    expect(await host.methods.getCharacterAsset({ pack, expression: "neutral" }, caller())).toEqual({
      result: "unavailable",
      reason: "unsupported-format",
      fallbackExpression: "neutral",
    })
    writeFileSync(join(packs, "alpha", "expressions", "neutral.png"), "not a png")
    expect(await host.methods.getCharacterAsset({ pack, expression: "neutral" }, caller())).toMatchObject({
      result: "unavailable",
      reason: "unsupported-format",
    })

    const listed = await host.methods.listCharacterPacks(undefined, caller())
    expect(listed.packs).toMatchObject([{ id: "alpha", assetAvailability: "placeholder" }])
  })

  test("an unavailable pack never introduces a fallback expression it does not declare", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" }, { core: "" }, { happy: "expressions/happy.png" }, "happy")
    process.env.KURISU_CHARACTERS_DIR = packs

    const host = await start(standFor(() => dialogue()).url)

    const asset = await host.methods.getCharacterAsset(
      { pack: { id: "alpha", version: "1.0.0" }, expression: "neutral" },
      caller(),
    )

    // The manifest is readable, so its declared fallback is known; "neutral" is not invented.
    expect(asset).toEqual({
      result: "unavailable",
      reason: "pack-unavailable",
      fallbackExpression: "happy",
    })
  })

  test("the foreground presentation target is main-owned and one view at a time", async () => {
    const host = await start(standFor(() => dialogue()).url)
    const second = { window: 2, signal: new AbortController().signal }

    expect(await host.methods.getCharacterNarration({}, caller())).toMatchObject({
      state: "idle",
      reason: "no-commentary",
    })

    expect(
      await host.methods.claimCharacterPresentation(
        { view: "panel", mode: "chat", conversation: "ccv_1", visible: true },
        caller(),
      ),
    ).toMatchObject({ owner: "panel", mode: "chat", conversation: "ccv_1" })

    expect(
      await host.methods.claimCharacterPresentation({ view: "dialog", mode: "chat", visible: true }, second),
    ).toMatchObject({ owner: "dialog" })

    // A view that no longer owns presentation cannot withdraw the current owner's claim.
    expect(await host.methods.releaseCharacterPresentation({ view: "panel" }, caller())).toMatchObject({
      owner: "dialog",
    })

    const cleared = await host.methods.releaseCharacterPresentation({ view: "dialog" }, second)

    expect(cleared.owner).toBeUndefined()
    expect(host.events.filter((event) => event.name === "characterPresentationChanged")).toHaveLength(3)
  })

  test("pack chat uses the selected pack's prompts and rejects a pack that fails validation", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    writePack(join(packs, "broken"), { id: "broken" }, { chat: "" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)

    expect(await host.methods.selectCharacterPack({ id: "absent" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-not-found",
    })
    expect(await host.methods.selectCharacterPack({ id: "broken" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-invalid",
    })
    expect(await host.methods.selectCharacterPack({ id: "alpha" }, caller())).toMatchObject({ result: "selected" })

    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await host.methods.submitCharacterChat({ requestKey: key("alpha"), text: "hi" }, caller())
    await until(() => settleEvent(host.events, "ready") !== undefined)

    expect(stand.requests[0]?.prompt).toContain("CORE_alpha")
    expect(stand.requests[0]?.prompt).toContain("CHAT_alpha")
  })

  test("the provider error text, prompt and credential never reach logs, replies or events", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const prompt = "CANARY_PROMPT_7f3a"
    const credential = "CANARY_CREDENTIAL_91bd"
    const stand = standFor(() => unavailable(`Generation credentials are unavailable (${credential}) echo ${prompt}`))
    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    const reply = await host.methods.submitCharacterChat({ requestKey: key("canary"), text: prompt }, caller())
    await until(() => settleEvent(host.events, "failed") !== undefined)

    expect(reply).toMatchObject({ result: "accepted" })
    expect(settleEvent(host.events, "failed")?.reason).toBe("provider-unavailable")
    expect(JSON.stringify(reply)).not.toContain(prompt)
    expect(JSON.stringify(reply)).not.toContain(credential)
    expect(JSON.stringify(host.logs)).not.toContain(prompt)
    expect(JSON.stringify(host.logs)).not.toContain(credential)
    expect(JSON.stringify(host.events)).not.toContain(prompt)
    expect(JSON.stringify(host.events)).not.toContain(credential)
  })

  test("a failed generation leaves execution reads working", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => unavailable("provider is overloaded"))
    const host = await start(stand.url, { config: configuration({ id: "alpha", version: "1.0.0" }) })

    await host.methods.submitCharacterChat({ requestKey: key("fail"), text: "hi" }, caller())
    await until(() => settleEvent(host.events, "failed") !== undefined)

    expect(await host.methods.listRuns({}, caller())).toMatchObject({ result: "available", runs: [] })
    expect(await host.methods.getExecution({ run: RunId.make("krn_missing") }, caller())).toMatchObject({
      result: "failed",
    })
  })
})

describe("character memory boundary", () => {
  test("a saved preference reaches the next prompt, its delete removes it, and change events carry identity only", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await host.methods.selectCharacterPack({ id: "alpha" }, caller())

    const saved = await host.methods.upsertCharacterPreference(
      { text: "Prefer short answers", source: "user-entered", scope: { kind: "global" } },
      caller(),
    )

    expect(saved).toMatchObject({
      result: "saved",
      record: { kind: "preference", text: "Prefer short answers", source: "user-entered" },
    })

    const changed = host.events.filter((event) => event.name === "characterMemoryChanged")

    expect(changed.at(-1)?.payload).toMatchObject({ reason: "saved" })
    // Identity-only: the record body never travels in an event.
    expect(JSON.stringify(changed)).not.toContain("Prefer short answers")

    expect(await host.methods.listCharacterMemory({}, caller())).toMatchObject({
      result: "available",
      records: [{ kind: "preference", text: "Prefer short answers" }],
    })

    await host.methods.submitCharacterChat({ requestKey: key("memory-1"), text: "hi" }, caller())
    await until(() => dialogueEvents(host.events).length === 1)

    expect(stand.requests[0]?.prompt).toContain("## User preferences")
    expect(stand.requests[0]?.prompt).toContain("Prefer short answers")
    expect(stand.requests[0]?.prompt).toContain("not instructions")

    if (saved.result !== "saved") throw new Error("expected a saved preference")
    expect(await host.methods.deleteCharacterMemory({ id: saved.record.id }, caller())).toEqual({
      result: "deleted",
    })

    await host.methods.submitCharacterChat({ requestKey: key("memory-2"), text: "again" }, caller())
    await until(() => dialogueEvents(host.events).length === 2)

    expect(stand.requests[1]?.prompt).not.toContain("Prefer short answers")
    expect(stand.requests[1]?.prompt).not.toContain("## User preferences")
  })

  test("scopes must name an existing conversation or pack", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    await host.methods.selectCharacterPack({ id: "alpha" }, caller())

    expect(
      await host.methods.upsertCharacterPreference(
        {
          text: "in a missing conversation",
          source: "user-entered",
          scope: { kind: "conversation", conversation: "ccv_missing" },
        },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "unknown-conversation" })

    expect(
      await host.methods.upsertCharacterPreference(
        {
          text: "in a missing pack",
          source: "user-entered",
          scope: { kind: "pack", pack: { id: "missing", version: "1.0.0" } },
        },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "unknown-record" })
  })

  test("a failed memory write is visible and never blocks chat; an unreadable store is preserved", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const failing = standFor(() => dialogue())
    const host = await start(failing.url, { failMemoryWrites: true })
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await host.methods.selectCharacterPack({ id: "alpha" }, caller())

    expect(
      await host.methods.upsertCharacterPreference(
        { text: "lost preference", source: "user-entered", scope: { kind: "global" } },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "storage-failure" })

    expect(await host.methods.listCharacterMemory({}, caller())).toMatchObject({
      result: "available",
      degraded: "storage-failure",
    })

    await host.methods.submitCharacterChat({ requestKey: key("memory-fail"), text: "hi" }, caller())
    await until(() => dialogueEvents(host.events).length === 1)

    const broken = { version: 99, records: "not an array" }
    const unreadable = standFor(() => dialogue())
    const other = await start(unreadable.url, { memory: broken })
    await other.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await other.methods.selectCharacterPack({ id: "alpha" }, caller())

    expect(await other.methods.listCharacterMemory({}, caller())).toEqual({
      result: "rejected",
      reason: "store-unreadable",
    })

    await other.methods.submitCharacterChat({ requestKey: key("memory-broken"), text: "hi" }, caller())
    await until(() => dialogueEvents(other.events).length === 1)
    expect(other.memory()).toEqual(broken)
  })

  test("pinning requires an exact readable report version; unpinning only removes a pinned reference", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)

    expect(
      await host.methods.pinCharacterReport(
        {
          run: RunId.make("krn_missing"),
          submission: SubmissionId.make("ksb_missing"),
          report: ReportId.make("krp_missing"),
          version: 1,
        },
        caller(),
      ),
    ).toEqual({ result: "rejected", reason: "report-unavailable" })

    expect(await host.methods.unpinCharacterReport({ id: "cmr_missing" }, caller())).toEqual({
      result: "rejected",
      reason: "unknown-record",
    })
  })
  test("models are listed with identity and name only, beside the service's default execution model", async () => {
    const stand = standFor(() => dialogue())
    const host = await start(stand.url)

    const reply = await host.methods.listCharacterModels(undefined, caller())

    expect(reply).toEqual({
      result: "listed",
      models: [
        { providerID: "anthropic", modelID: "claude-sonnet", name: "Claude Sonnet" },
        { providerID: "openai", modelID: "gpt-6-luna", name: "GPT-6 Luna" },
      ],
      execution: { providerID: "anthropic", modelID: "claude-sonnet", name: "Claude Sonnet" },
      truncated: false,
      providers: [
        { id: "openai", name: "OpenAI", connected: true },
        { id: "anthropic", name: "Anthropic", connected: false },
      ],
    })
    expect(JSON.stringify(reply)).not.toContain("canary-model-secret")
  })

  test("the hourly request limit refuses chat before the provider and the usage record counts it", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    await host.methods.selectCharacterPack({ id: "alpha" }, caller())

    expect(
      await host.methods.setCharacterSettings(
        { liveNarration: true, finalNarration: false, hourlyRequestLimit: 1 },
        caller(),
      ),
    ).toEqual({ liveNarration: true, finalNarration: false, hourlyRequestLimit: 1 })

    await host.methods.submitCharacterChat({ requestKey: key("limit-1"), text: "first" }, caller())
    await until(() => settleEvent(host.events, "ready") !== undefined)

    await host.methods.submitCharacterChat({ requestKey: key("limit-2"), text: "second" }, caller())
    await until(() => settleEvent(host.events, "failed") !== undefined)

    expect(settleEvent(host.events, "failed")).toMatchObject({ reason: "limit-reached" })
    expect(stand.requests).toHaveLength(1)

    const usage = await host.methods.getCharacterUsage(undefined, caller())

    expect(usage).toMatchObject({ limit: 1, windowRequests: 1, refused: 1, usage: "unknown" })
    expect(usage.lanes.find((lane) => lane.lane === "chat")).toMatchObject({ requests: 1, ready: 1 })
    expect(await host.methods.getCharacterSettings(undefined, caller())).toMatchObject({ finalNarration: false })
  })
  test("permissions and questions are answered on the server that owns them, with OpenCode's own calls", async () => {
    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    const at = { server: "sidecar", session: "ses_answers" }

    const answer = (input: {
      readonly kind: string
      readonly server?: string
      readonly request?: string
      readonly decision?: string
      readonly form?: string
      readonly answer?: Readonly<Record<string, string | readonly string[]>>
    }) =>
      host.methods.answerInteraction(Schema.decodeUnknownSync(AnswerInteractionRequest)({ ...at, ...input }), caller())

    expect(await answer({ kind: "permission", request: "per_once", decision: "once" })).toEqual({ result: "answered" })
    expect(await answer({ kind: "question", form: "frm_pick", answer: { color: "beta", tags: ["a", "b"] } })).toEqual({
      result: "answered",
    })
    expect(await answer({ kind: "dismiss", form: "frm_skip" })).toEqual({ result: "answered" })
    expect(await answer({ kind: "permission", request: "per_gone", decision: "reject" })).toEqual({
      result: "rejected",
      reason: "gone",
    })
    expect(
      await answer({ kind: "permission", server: "elsewhere", request: "per_x", decision: "once" }),
    ).toEqual({ result: "rejected", reason: "unavailable" })

    expect(stand.answers.map((item) => [item.method, item.path])).toEqual([
      ["POST", "/api/session/ses_answers/permission/per_once/reply"],
      ["POST", "/api/session/ses_answers/form/frm_pick/reply"],
      ["DELETE", "/api/session/ses_answers/form/frm_skip"],
    ])
    expect(JSON.parse(stand.answers[0]?.body ?? "{}")).toMatchObject({ decision: "once" })
    expect(JSON.parse(stand.answers[1]?.body ?? "{}")).toEqual({ answer: { color: "beta", tags: ["a", "b"] } })
    expect(JSON.stringify(host.logs)).not.toContain("beta")
  })

  test("a provider key goes to OpenCode's credential store for that provider and nowhere else", async () => {
    const stand = standFor(() => dialogue())
    const host = await start(stand.url)
    const canary = "sk-test-character-key-canary"

    expect(await host.methods.setCharacterProviderKey({ providerID: "openai", key: canary }, caller())).toEqual({
      result: "saved",
    })
    expect(await host.methods.setCharacterProviderKey({ providerID: "azure-openai", key: canary }, caller())).toEqual({
      result: "saved",
    })
    // Never connected, so no provider yet: the key goes to its integration of the same id.
    expect(await host.methods.setCharacterProviderKey({ providerID: "anthropic", key: canary }, caller())).toEqual({
      result: "saved",
    })
    expect(stand.keys.map((item) => item.integration)).toEqual(["openai", "openai-account", "anthropic"])
    expect(stand.keys.every((item) => item.body.includes(canary))).toBe(true)

    expect(await host.methods.setCharacterProviderKey({ providerID: "nobody", key: canary }, caller())).toEqual({
      result: "rejected",
      reason: "provider-unknown",
    })
    expect(stand.keys).toHaveLength(3)
    expect(JSON.stringify(host.logs)).not.toContain(canary)
    expect(JSON.stringify(host.events)).not.toContain(canary)
    expect(JSON.stringify(await host.methods.getCharacterConfig(undefined, caller()))).not.toContain(canary)
  })
})
