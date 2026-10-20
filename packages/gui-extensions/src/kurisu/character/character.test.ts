import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ServiceUnavailableError } from "@opencode/protocol/errors"
import type { IpcImpl, Mutable, Persisted } from "../../sdk/core"
import { Scope } from "../../sdk/main"
import type { Scope as ScopeType } from "../../sdk/main"
import {
  CharacterConversationState,
  CharacterGenerationStatus,
  CharacterProviderConfig,
  Kurisu,
  RunId,
  SubmissionKey,
  type CharacterCapabilities,
} from "../contract"
import { defaultCapabilities } from "./capabilities"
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
const standFor = (answer: (body: GeneratedBody) => Response | Promise<Response>) => {
  const requests: GeneratedBody[] = []

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (incoming) => {
      if (new URL(incoming.url).pathname !== "/api/experimental/generate")
        return new Response("not found", { status: 404 })

      // SAFETY: the loopback test server receives the client's own request body, whose shape this test controls.
      const body = (await incoming.json()) as GeneratedBody
      requests.push(body)

      return answer(body)
    },
  })

  servers.push(server)

  return { url: server.url.origin, requests }
}

const generated = (text: string) =>
  new Response(JSON.stringify({ data: { text } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

const unavailable = (message: string) =>
  new Response(JSON.stringify(ServiceUnavailableError.make({ message, service: "provider" })), {
    status: 503,
    headers: { "content-type": "application/json" },
  })

type Event = { readonly name: string; readonly payload: unknown }

type GenerationEvent = {
  readonly requestId: string
  readonly status: CharacterGenerationStatus
  readonly revision: number
  readonly reason?: string
}

const GenerationStatusEvent = Schema.Struct({
  requestId: Schema.String,
  status: CharacterGenerationStatus,
  revision: Schema.Number,
  reason: Schema.optional(Schema.String),
})

type LogEntry = { readonly level: string; readonly message: string; readonly data: unknown }

/** What the execution owner seeds its reference store with: nothing, or an envelope this build may not read. */
type Seed = null | { readonly version: number; readonly runs: string }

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
) => {
  mkdirSync(root, { recursive: true })
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: pack.id,
      name: pack.name ?? pack.id,
      version: pack.version ?? "1.0.0",
      expressions: { neutral: "expressions/neutral.png" },
      fallbackExpression: "neutral",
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

/** Starts the real main entry against `standUrl` and returns the registered Ipc plus what it logged, emitted and stored. */
const start = async (standUrl: string, options: { pack?: { id: string; version: string } } = {}) => {
  const registered = Promise.withResolvers<IpcImpl<typeof Kurisu.spec>>()
  const events: Event[] = []
  const logs: LogEntry[] = []
  const scope: ScopeType = Scope.make("kurisu-character-test", { timeout: 1_000, log: () => undefined })

  let mode: "chat" | "agent" = "chat"

  let characterConfig: CharacterProviderConfig = {
    providerID: "",
    modelID: "",
    pack: options.pack ?? { id: "kurisu", version: "0.1.0" },
    revision: 0,
  }

  let conversations: Mutable<CharacterConversationState> = { conversations: [] }
  let capabilities: CharacterCapabilities = defaultCapabilities
  const references: Seed = null

  await setup({
    id: "kurisu",
    add: unused,
    list: unused,
    t: unused,
    plural: unused,
    stores: {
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
      characterConversations: {
        get value() {
          return conversations
        },
        ready: () => true,
        update: (mutate) => {
          mutate(conversations)
        },
        set: unused,
      },
      characterCapabilities: {
        get value() {
          return capabilities
        },
        ready: () => true,
        update: unused,
        set: (value) => {
          capabilities = value
        },
      },
    },
    scope,
    storage: { store: unused, remove: unused },
    log: {
      write: (level, message, data) => {
        logs.push({ level, message, data })
      },
    },
    lifecycle: { restart: unused },
    build: { version: "test", channel: "local", platform: "desktop", packaged: false },
    serverEndpoints: {
      get: (id) => (id === "sidecar" ? { id, url: standUrl, headers: { authorization: "Bearer test" }, local: true } : undefined),
    },
    windows: { get: unused, list: unused, focused: unused, on: unused },
    embeds: { create: unused },
    cli: { version: "test", command: [], development: true },
    provide(token, impl) {
      if (token.id !== Kurisu.id || token.spec !== Kurisu.spec) throw new Error("unexpected IPC contract")
      // SAFETY: the checked token fixes the implementation's contract; the host's generic S cannot narrow it.
      const methods = impl as IpcImpl<typeof Kurisu.spec>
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
    capabilities: () => capabilities,
    closeConfiguration: () => characterConfig,
  }
}

const caller = (signal: AbortSignal = new AbortController().signal) => ({ window: 1, signal })

const chatKey = Schema.decodeSync(SubmissionKey)("chat-1")

const until = async (condition: () => boolean, ms = 2_000) => {
  const deadline = Date.now() + ms

  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time")
    await Bun.sleep(5)
  }
}

const generationEvents = (events: ReadonlyArray<Event>): ReadonlyArray<GenerationEvent> =>
  events.flatMap((event) => {
    if (event.name !== "characterGenerationChanged") return []
    const decoded = Schema.decodeUnknownOption(GenerationStatusEvent)(event.payload)

    return Option.isSome(decoded) ? [decoded.value] : []
  })

describe("character generation boundary", () => {
  test("generates a response for the configured model and reports measured capabilities", async () => {
    const stand = standFor(() => generated("hello"))
    const host = await start(stand.url)

    // The provider hooks the entry's `emit` through the Ipc provider, which the narrow host does not wire; drive the
    // methods directly and read the returned replies instead.
    const configured = await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())
    expect(configured).toEqual({
      providerID: "luna",
      modelID: "luna-chat",
      pack: { id: "kurisu", version: "0.1.0" },
      revision: 1,
    })

    const reply = await host.methods.generateCharacter({ conversation: "c1", text: "hi" }, caller())

    expect(reply).toMatchObject({ result: "ready", text: "hello", revision: 1 })
    expect(stand.requests).toEqual([{ prompt: "hi", model: { providerID: "luna", id: "luna-chat" } }])
    expect(host.logs).toEqual([])
    expect(host.capabilities()).toEqual({
      structuredOutput: "unavailable",
      usageAccounting: "unavailable",
      outputTokenLimit: "unavailable",
      cancellation: "verified",
      toolsExposed: "verified",
    })
  })

  test("cancelling an in-flight generation settles it as cancelled", async () => {
    const stand = standFor(async () => {
      await Bun.sleep(200)

      return generated("late")
    })

    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const pending = host.methods.generateCharacter({ conversation: "c1", text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    const requestId = generationEvents(host.events)[0]?.requestId

    if (!requestId) throw new Error("expected a generating event")

    await host.methods.cancelCharacterGeneration({ requestId }, caller())

    expect(await pending).toMatchObject({ result: "failed", reason: "cancelled" })
    expect(host.logs[0]).toMatchObject({ message: "kurisu character generation failed", data: { kind: "cancelled" } })
  })

  test("a configuration change discards a late response instead of publishing it", async () => {
    const stand = standFor(async () => {
      await Bun.sleep(100)

      return generated("late")
    })

    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const pending = host.methods.generateCharacter({ conversation: "c1", text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    await host.methods.setCharacterConfig({ providerID: "mika", modelID: "mika-chat" }, caller())

    expect(await pending).toMatchObject({ result: "failed", reason: "cancelled" })
    expect(host.closeConfiguration().revision).toBe(2)
  })

  test("closing the instance scope aborts in-flight generation", async () => {
    const stand = standFor(async () => {
      await Bun.sleep(200)

      return generated("late")
    })

    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const pending = host.methods.generateCharacter({ conversation: "c1", text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    await host.scope.close()

    expect(await pending).toMatchObject({ result: "failed", reason: "cancelled" })
  })

  test("two concurrent requests share one runtime and both settle", async () => {
    const stand = standFor(() => generated("pong"))
    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const [first, second] = await Promise.all([
      host.methods.generateCharacter({ conversation: "c1", text: "one" }, caller()),
      host.methods.generateCharacter({ conversation: "c1", text: "two" }, caller()),
    ])

    expect(first).toMatchObject({ result: "ready", text: "pong" })
    expect(second).toMatchObject({ result: "ready", text: "pong" })
    expect(stand.requests).toHaveLength(2)
  })

  test("a failed generation leaves execution reads working", async () => {
    const stand = standFor(() => unavailable("provider is overloaded"))
    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    expect(await host.methods.generateCharacter({ conversation: "c1", text: "hi" }, caller())).toMatchObject({
      result: "failed",
      reason: "provider-error",
    })

    expect(await host.methods.listRuns({}, caller())).toMatchObject({ result: "available", runs: [] })
    expect(await host.methods.getExecution({ run: RunId.make("krn_missing") }, caller())).toMatchObject({
      result: "failed",
    })
  })

  test("logs and replies never carry the prompt or a provider credential", async () => {
    const prompt = "CANARY_PROMPT_7f3a"
    const credential = "CANARY_CREDENTIAL_91bd"
    const stand = standFor(() => unavailable(`Generation credentials are unavailable (${credential}) echo ${prompt}`))
    const host = await start(stand.url)
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const reply = await host.methods.generateCharacter({ conversation: "c1", text: prompt }, caller())

    expect(reply).toMatchObject({ result: "failed", reason: "authentication-failed" })
    expect(JSON.stringify(reply)).not.toContain(prompt)
    expect(JSON.stringify(reply)).not.toContain(credential)
    expect(JSON.stringify(host.logs)).not.toContain(prompt)
    expect(JSON.stringify(host.logs)).not.toContain(credential)
    expect(JSON.stringify(host.events)).not.toContain(prompt)
    expect(JSON.stringify(host.events)).not.toContain(credential)
  })
})

describe("character packs", () => {
  test("selecting a pack validates it, persists it and feeds its prompts to chat", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => generated("ok"))
    const host = await start(stand.url)

    const selected = await host.methods.selectCharacterPack({ id: "alpha" }, caller())

    expect(selected).toMatchObject({
      result: "selected",
      config: { pack: { id: "alpha", version: "1.0.0" }, revision: 1 },
    })

    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const listed = await host.methods.listCharacterPacks(undefined, caller())

    expect(listed.selected).toEqual({ id: "alpha", version: "1.0.0" })
    expect(listed.packs).toEqual([{ id: "alpha", name: "alpha", version: "1.0.0", available: true }])

    const reply = await host.methods.submitCharacterChat({ requestKey: chatKey, text: "hi" }, caller())

    expect(reply).toMatchObject({ result: "accepted" })
    expect(stand.requests[0]?.prompt).toBe("CORE_alpha\n\nCHAT_alpha\n\nConversation:\n\nUser: hi\nCharacter:")
  })

  test("an unknown pack is rejected without touching the selection", async () => {
    process.env.KURISU_CHARACTERS_DIR = packRoot()

    const stand = standFor(() => generated("ok"))
    const host = await start(stand.url)

    expect(await host.methods.selectCharacterPack({ id: "absent" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-not-found",
    })
    expect(host.closeConfiguration()).toEqual({
      providerID: "",
      modelID: "",
      pack: { id: "kurisu", version: "0.1.0" },
      revision: 0,
    })
  })

  test("an invalid pack is listed as unavailable and cannot be selected", async () => {
    const packs = packRoot()
    writePack(join(packs, "broken"), { id: "broken" }, { chat: "" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => generated("ok"))
    const host = await start(stand.url)

    expect(await host.methods.selectCharacterPack({ id: "broken" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-invalid",
    })
    expect(host.closeConfiguration().pack).toEqual({ id: "kurisu", version: "0.1.0" })
    expect(host.logs[0]).toMatchObject({ message: "kurisu character pack rejected", data: { kind: "invalid" } })

    const listed = await host.methods.listCharacterPacks(undefined, caller())

    expect(listed.packs).toEqual([{ id: "broken", name: "broken", version: "1.0.0", available: false }])
  })

  test("an id shared by several versions needs an explicit version", async () => {
    const packs = packRoot()
    writePack(join(packs, "dual-1"), { id: "dual", version: "1.0.0" })
    writePack(join(packs, "dual-2"), { id: "dual", version: "2.0.0" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(() => generated("ok"))
    const host = await start(stand.url)

    expect(await host.methods.selectCharacterPack({ id: "dual" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-ambiguous",
    })

    expect(await host.methods.selectCharacterPack({ id: "dual", version: "2.0.0" }, caller())).toMatchObject({
      result: "selected",
      config: { pack: { id: "dual", version: "2.0.0" } },
    })
  })

  test("changing the pack aborts an in-flight reply from the old persona", async () => {
    const packs = packRoot()
    writePack(join(packs, "alpha"), { id: "alpha" })
    writePack(join(packs, "beta"), { id: "beta" })
    process.env.KURISU_CHARACTERS_DIR = packs

    const stand = standFor(async () => {
      await Bun.sleep(200)

      return generated("late")
    })

    const host = await start(stand.url)

    await host.methods.selectCharacterPack({ id: "alpha" }, caller())
    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    const pending = host.methods.submitCharacterChat({ requestKey: chatKey, text: "hi" }, caller())
    await until(() => stand.requests.length === 1)

    expect(await host.methods.selectCharacterPack({ id: "beta" }, caller())).toMatchObject({ result: "selected" })

    expect(await pending).toMatchObject({ result: "rejected", reason: "cancelled" })
    expect(host.closeConfiguration().revision).toBe(3)
  })

  test("an unavailable configured pack rejects chat before contacting the provider", async () => {
    process.env.KURISU_CHARACTERS_DIR = packRoot()

    const stand = standFor(() => generated("ok"))
    const host = await start(stand.url, { pack: { id: "missing", version: "9.9.9" } })

    await host.methods.setCharacterConfig({ providerID: "luna", modelID: "luna-chat" }, caller())

    expect(await host.methods.submitCharacterChat({ requestKey: chatKey, text: "hi" }, caller())).toEqual({
      result: "rejected",
      reason: "pack-unavailable",
    })
    expect(stand.requests).toEqual([])
    expect(host.logs[0]).toMatchObject({
      message: "kurisu character pack unavailable",
      data: { id: "missing", version: "9.9.9", kind: "missing" },
    })
  })
})
