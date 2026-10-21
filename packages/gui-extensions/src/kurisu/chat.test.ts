import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { Live } from "../sdk"
import type { CharacterGenerationStatus, SubmitCharacterChatReply } from "./contract"
import { createChat } from "./chat"

type Submit = (request: { readonly requestKey: string; readonly text: string }) => Promise<SubmitCharacterChatReply>

type GenerationEvent = {
  readonly requestId: string
  readonly conversation: string
  readonly pack: { readonly id: string; readonly version: string }
  readonly status: CharacterGenerationStatus
  readonly revision: number
}

type Submitter = { current: Submit }

const createHarness = () => {
  const listeners = new Map<string, Set<(value: GenerationEvent) => void>>()
  const submit: Submitter = { current: async () => ({ result: "rejected", reason: "busy" }) }
  const assetRequests: string[] = []

  const emit = (name: string, value: GenerationEvent) => {
    for (const listener of listeners.get(name) ?? []) listener(value)
  }

  const client = {
    getCharacterAsset: async (request: { readonly expression: string }) => {
      assetRequests.push(request.expression)

      return { result: "available" as const, mimeType: "image/png" as const, data: "AA==", bytes: 1, width: 1, height: 1 }
    },
    getCharacterConfig: async () => ({
      providerID: "provider",
      modelID: "model",
      pack: { id: "kurisu", version: "0.1.0" },
      revision: 0,
    }),
    listCharacterPacks: async () => ({ packs: [], selected: { id: "kurisu", version: "0.1.0" }, truncated: false }),
    listCharacterConversations: async () => ({
      result: "available" as const,
      conversations: [{ id: "ccv_1", updatedAt: 1, messageCount: 0, pending: false }],
      activeConversationId: "ccv_1",
    }),
    getCharacterConversation: async () => ({
      result: "available" as const,
      page: { conversation: "ccv_1", messages: [], complete: true },
    }),
    getCharacterPendingSend: async () => null,
    claimCharacterPresentation: async () => ({ generation: 1 }),
    releaseCharacterPresentation: async () => ({ generation: 1 }),
    beginCharacterSend: async () => ({
      result: "prepared" as const,
      send: { requestKey: "k1", text: "hi", conversation: "ccv_1", revision: 0 },
    }),
    submitCharacterChat: (request: { readonly requestKey: string; readonly text: string }) => submit.current(request),
    confirmCharacterSend: async () => undefined,
    abandonCharacterSend: async () => undefined,
    on(name: string, listener: (value: GenerationEvent) => void) {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)

      return () => set.delete(listener)
    },
  }

  const [generation, setGeneration] = createSignal(1)
  const restart = () => setGeneration((value) => value + 1)

  const liveKurisu = Live.accessor(() => ({ status: "active" as const, value: client, generation: generation() }))

  // SAFETY: the harness provides exactly the members createChat reads; every other capability is unreachable.
  const ctx = {
    uses: { kurisu: liveKurisu },
    signal: new AbortController().signal,
    t: (key: string) => key,
  } as never

  return { ctx, emit, submit, restart, assetRequests }
}

const flush = async () => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

test("a terminal event before an admission reply never revives the spinner", async () => {
  const host = createHarness()
  const pending = Promise.withResolvers<SubmitCharacterChatReply>()

  host.submit.current = () => pending.promise

  let chat: ReturnType<typeof createChat> | undefined

  const dispose = createRoot((stop) => {
    chat = createChat(host.ctx)

    return stop
  })

  await flush()

  if (!chat) throw new Error("expected a controller")
  void chat.send("hi")
  await flush()

  host.emit("characterGenerationChanged", {
    requestId: "ccr_1",
    conversation: "ccv_1",
    pack: { id: "kurisu", version: "0.1.0" },
    status: "ready",
    revision: 0,
  })
  await flush()

  pending.resolve({ result: "accepted", requestId: "ccr_1", conversation: "ccv_1", revision: 0 })
  await flush()

  expect(chat.generating()).toBe(false)
  dispose()
})

test("a reply from a departed provider generation does not mutate current state", async () => {
  const host = createHarness()
  const pending = Promise.withResolvers<SubmitCharacterChatReply>()

  host.submit.current = () => pending.promise

  let chat: ReturnType<typeof createChat> | undefined

  const dispose = createRoot((stop) => {
    chat = createChat(host.ctx)

    return stop
  })

  await flush()

  if (!chat) throw new Error("expected a controller")
  void chat.send("hi")
  await flush()

  host.restart()
  await flush()

  pending.resolve({ result: "accepted", requestId: "ccr_3", conversation: "ccv_1", revision: 0 })
  await flush()

  expect(chat.generating()).toBe(false)
  dispose()
})

test("a settled reply never means generating", async () => {
  const host = createHarness()

  host.submit.current = async () => ({
    result: "settled",
    requestId: "ccr_2",
    conversation: "ccv_1",
    revision: 0,
    status: "complete",
  })

  let chat: ReturnType<typeof createChat> | undefined

  const dispose = createRoot((stop) => {
    chat = createChat(host.ctx)

    return stop
  })

  await flush()

  if (!chat) throw new Error("expected a controller")
  await chat.send("hi")
  await flush()

  expect(chat.generating()).toBe(false)
  dispose()
})

test("a portrait that asks for art before the configuration loads still gets it once it arrives", async () => {
  const host = createHarness()
  let chat: ReturnType<typeof createChat> | undefined

  const dispose = createRoot((stop) => {
    chat = createChat(host.ctx)

    return stop
  })

  if (!chat) throw new Error("expected a controller")

  // The taskbar icon mounts at once, before the window has read the selected pack.
  chat.ensureAsset("neutral")

  expect(host.assetRequests).toEqual([])

  await flush()

  expect(host.assetRequests).toEqual(["neutral"])
  expect(chat.asset("neutral")).toBe("data:image/png;base64,AA==")
  dispose()
})
