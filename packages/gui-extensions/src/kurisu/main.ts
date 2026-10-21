import path from "node:path"
import type { IpcProvider } from "../sdk"
import type { MainSetup } from "../sdk/main"
import { KurisuCompanion } from "./companion/contract"
import { loadNative } from "./companion/native"
import { createCompanion } from "./companion/owner"
import { Kurisu, ServerId } from "./contract"
import type {
  CharacterConversation,
  CharacterFailure,
  CharacterGenerationStatus,
  CharacterMessage,
  CharacterPackRef,
  CharacterProviderConfig,
} from "./contract"
import { createExecution } from "./execution/execution"
import { createNarration } from "./character/narration"
import { createPresentation } from "./character/presentation"
import { capabilitiesFor } from "./character/capabilities"
import { CharacterPackError, discoverCharacterPacks, hasPackAsset, loadPack, promptAvailable, readPackAsset } from "./character/pack"
import type { LoadedPack } from "./character/pack"
import { decodeDialogue } from "./character/dialogue"
import { assembleCharacterPrompt, repairInstruction } from "./character/prompts"
import { CharacterGenerationError, DEFAULT_TIMEOUT_MS, generateCharacterText } from "./character/provider"
import {
  conversationPage,
  createCharacterStore,
  findRequest,
  promptHistory,
  settleMessage,
  summarize,
  withinCharacterBounds,
} from "./character/store"
import type { CharacterStore } from "./contract"
import type definition from "./index"

/** The desktop's canonical local server id, as `ServerRef.id` and `ServerEndpoints.get` use it. */
const LocalServer = ServerId.make("sidecar")

/** One chat request may take this long, including the single repair attempt. */
const CHAT_DEADLINE_MS = DEFAULT_TIMEOUT_MS + 15_000

/** Desktop-wide concurrent generations. A single conversation is always limited to one. */
const CHAT_CONCURRENCY = 2

/**
 * Where packs live. `KURISU_CHARACTERS_DIR` is an exclusive development override. A packaged app reads only its
 * bundled resource directory; a source run reads only `cwd/characters`. The launch directory never contributes persona
 * content to an installed build.
 */
const packRoots = (packaged: boolean) => {
  const override = process.env.KURISU_CHARACTERS_DIR

  if (override) return [path.resolve(override)]

  if (packaged) return process.resourcesPath ? [path.resolve(process.resourcesPath, "characters")] : []

  return [path.resolve(process.cwd(), "characters")]
}

const matchingPacks = (roots: readonly string[], id: string, version?: string) =>
  discoverCharacterPacks(roots).packs.filter(
    (entry) => entry.manifest.id === id && (version === undefined || entry.manifest.version === version),
  )

/** Resolves one configured pack, requiring a unique match and a fully valid pack. */
const resolvePack = (roots: readonly string[], reference: CharacterPackRef): LoadedPack => {
  const found = matchingPacks(roots, reference.id, reference.version)

  if (found.length === 0) throw new CharacterPackError("missing", "character pack not found")

  if (found.length > 1) throw new CharacterPackError("ambiguous", "character pack id is ambiguous")

  return loadPack(found[0].root)
}

const sameConfiguration = (left: CharacterProviderConfig, right: CharacterProviderConfig) =>
  left.providerID === right.providerID &&
  left.modelID === right.modelID &&
  left.pack.id === right.pack.id &&
  left.pack.version === right.pack.version &&
  left.revision === right.revision

const newID = (prefix: string) => `${prefix}_${crypto.randomUUID()}`

/** Loads a listed pack without failing the whole listing on one invalid pack. */
const attemptLoad = (root: string): LoadedPack | undefined => {
  try {
    return loadPack(root)
  } catch {
    return undefined
  }
}

/** The validator rejected the model body after the one repair attempt; its summary never contains model output. */
class InvalidDialogue extends Error {
  constructor() {
    super("invalid dialogue")
    this.name = "InvalidDialogue"
  }
}

const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode
  const characterConfig = ctx.stores.characterConfig
  const conversations = createCharacterStore(ctx.stores.characterConversations, ctx.log)
  const packRoot = packRoots(ctx.build.packaged)
  let provider: IpcProvider<typeof Kurisu.spec> | undefined
  let companionProvider: IpcProvider<typeof KurisuCompanion.spec> | undefined
  let narration: ReturnType<typeof createNarration> | undefined

  // One foreground presentation target for every window: readable dialogue is never limited, fresh cues and sound are.
  const presentation = createPresentation({
    windows: ctx.windows,
    changed: (value) => provider?.emit("characterPresentationChanged", value),
    visible: (visible) => narration?.target(visible),
  })

  // The companion's single state machine and taskbar window (docs/companion). It reads C's live observations below.
  const companion = createCompanion({
    surfaces: ctx.surfaces,
    windows: ctx.windows,
    prefs: ctx.stores.companion,
    native: () =>
      loadNative(process.platform, (error) => ctx.log.write("warn", "kurisu companion native unavailable", { error })),
    signal: ctx.scope.signal,
    t: (key) => ctx.t(key),
    changed: () => companionProvider?.changed(),
    open: (request, window) => companionProvider?.emit("open", request, window),
    forward: (request, window) => companionProvider?.emit("forward", request, window),
    session: (target, window) => companionProvider?.emit("session", target, window),
    narration: () => narration?.get() ?? { revision: 0, at: Date.now(), state: "idle", reason: "no-commentary" },
  })

  const execution = createExecution({
    store: ctx.stores.executionReferences,
    endpoints: ctx.serverEndpoints,
    mode: () => mode.value,
    signal: ctx.scope.signal,
    log: ctx.log,
    emit: {
      snapshot: (snapshot) => {
        // Invalidate obsolete narration before the factual state reaches any window. A narrator fault stays here.
        try {
          narration?.track(snapshot)
        } catch {
          ctx.log.write("warn", "kurisu live narration tracking failed", {})
        }

        companion.track(snapshot)
        provider?.emit("executionChanged", snapshot)
      },
      observation: (observation) => {
        companion.observe(observation)
        provider?.emit("observation", observation)
      },
    },
  })

  const activeGenerations = new Map<
    string,
    { readonly controller: AbortController; readonly conversation: string; readonly revision: number }
  >()

  const conversationInFlight = new Set<string>()

  narration = createNarration({
    endpoints: ctx.serverEndpoints,
    server: LocalServer,
    signal: ctx.scope.signal,
    log: ctx.log,
    config: () => characterConfig.value,
    pack: (reference) => resolvePack(packRoot, reference),
    targetVisible: () => presentation.visible(),
    // Chat has priority for the shared desktop generation cap; narration only uses a genuinely free slot.
    sharedSlot: () => activeGenerations.size < CHAT_CONCURRENCY,
    publish: (value) => {
      provider?.emit("characterNarrationChanged", value)
      companionProvider?.changed()
    },
  })

  const stopNarration = execution.observe((observation) => {
    try {
      narration?.observe(observation)
    } catch {
      ctx.log.write("warn", "kurisu live narration observation failed", {})
    }
  })

  ctx.scope.addFinalizer(() => {
    stopNarration()
    narration?.dispose()
  })

  conversations.migrate()
  conversations.recover()

  // Losing the instance must not leave a fetch running against a dead Ipc. The scope signal already aborts the
  // combined request signal; this also clears the map so nothing settles against an unloaded extension.
  ctx.scope.addFinalizer(() => {
    for (const generation of activeGenerations.values()) generation.controller.abort()
    activeGenerations.clear()
  })

  const abortAll = () => {
    for (const generation of activeGenerations.values()) generation.controller.abort()
  }

  const emitStatus = (input: {
    readonly requestId: string
    readonly conversation: string
    readonly pack: CharacterPackRef
    readonly status: CharacterGenerationStatus
    readonly revision: number
    readonly reason?: CharacterFailure
  }) => provider?.emit("characterGenerationChanged", input)

  const conversationsChanged = (
    reason: "admitted" | "settled" | "created" | "selected" | "deleted",
    conversation?: string,
  ) => provider?.emit("characterConversationsChanged", conversation ? { reason, conversation } : { reason })

  /** Settles pending records this process no longer owns, so listing never presents them as normal in-flight work. */
  const recoverOwnerless = () => {
    const recovered = conversations.recover(new Set(activeGenerations.keys()))

    // A write that failed still yields the readable settled state below; the read reply reports the degradation.
    if (recovered.changed && recovered.written) conversationsChanged("settled")

    return recovered
  }

  /** Diagnostics only: never the prompt, the credential or a provider message. */
  const logFailure = (requestId: string, reason: CharacterFailure, revision: number, started: number) => {
    ctx.log.write("error", "kurisu character generation failed", {
      requestId,
      reason,
      revision,
      durationMs: Math.round(performance.now() - started),
    })
  }

  const reject = (reason: CharacterFailure) => ({ result: "rejected" as const, reason })

  /** Replaces one request's character outcome in the latest durable store. False when it cannot be written. */
  const settle = (
    conversationId: string,
    requestId: string,
    status: "complete" | "failed" | "cancelled" | "interrupted",
    reason?: CharacterFailure,
    segments?: CharacterMessage["segments"],
  ) => {
    const state = conversations.load()

    if (!state) return false

    const target = state.conversations.find((conversation) => conversation.id === conversationId)

    if (!target) return false

    if (
      !target.messages.some(
        (message) => message.role === "character" && message.requestId === requestId && message.status === "pending",
      )
    )
      return false

    const source = target.messages.find(
      (message) => message.role === "user" && message.requestId === requestId && message.config !== undefined,
    )

    const next: CharacterStore = {
      ...state,
      conversations: state.conversations.map((conversation) =>
        conversation.id === conversationId
          ? settleMessage(conversation, requestId, (message) => ({
              id: message.id,
              role: "character",
              createdAt: message.createdAt,
              status,
              requestId: message.requestId,
              // An older pending record has no configuration of its own; its originating request does.
              config: message.config ?? source?.config,
              reason,
              segments,
            }))
          : conversation,
      ),
    }

    return withinCharacterBounds(next, new Set(activeGenerations.keys())) && conversations.save(next)
  }

  /** True while the conversation the request belongs to is still stored; deletion is not a storage failure. */
  const storedConversation = (conversationId: string) =>
    conversations.load()?.conversations.some((conversation) => conversation.id === conversationId) ?? false

  /**
   * Records a reply that lost its slot or configuration. An unloaded owner returns without writing or emitting: the
   * next instance's recovery settles its pending request. Only deliberate deletion is not treated as a failed save.
   */
  const settleLost = (conversationId: string, requestId: string, config: CharacterProviderConfig, started: number) => {
    if (ctx.scope.signal.aborted) return

    if (!settle(conversationId, requestId, "cancelled", "cancelled") && storedConversation(conversationId)) {
      logFailure(requestId, "storage-failure", config.revision, started)
      emitStatus({ requestId, conversation: conversationId, pack: config.pack, status: "failed", revision: config.revision, reason: "storage-failure" })

      return
    }

    emitStatus({
      requestId,
      conversation: conversationId,
      pack: config.pack,
      status: "cancelled",
      revision: config.revision,
      reason: "cancelled",
    })
    conversationsChanged("settled", conversationId)
  }

  const runChat = async (input: {
    readonly requestId: string
    readonly conversationId: string
    readonly config: CharacterProviderConfig
    readonly pack: LoadedPack
    readonly history: ReadonlyArray<{ readonly role: "user" | "character"; readonly text: string }>
    readonly text: string
    readonly controller: AbortController
  }) => {
    const started = performance.now()
    const deadline = started + CHAT_DEADLINE_MS
    const signal = AbortSignal.any([ctx.scope.signal, input.controller.signal])

    const owns = () =>
      activeGenerations.get(input.requestId)?.controller === input.controller &&
      characterConfig.value.revision === input.config.revision &&
      !signal.aborted

    const remaining = () => Math.max(1, Math.round(deadline - performance.now()))

    const promptInput = {
      prompts: input.pack.prompts,
      mode: "chat" as const,
      history: input.history,
      message: input.text,
      expressions: Object.keys(input.pack.manifest.expressions),
      fallbackExpression: input.pack.manifest.fallbackExpression,
    }

    const generate = (prompt: string) =>
      generateCharacterText({
        endpoints: ctx.serverEndpoints,
        server: LocalServer,
        prompt,
        model: { providerID: input.config.providerID, modelID: input.config.modelID },
        signal,
        timeoutMs: remaining(),
        requestId: input.requestId,
      })

    try {
      let generated = await generate(assembleCharacterPrompt(promptInput))

      let decoded = decodeDialogue({
        text: generated.text,
        expressions: promptInput.expressions,
        fallbackExpression: promptInput.fallbackExpression,
        requestId: input.requestId,
      })

      // One repair attempt, inside the same deadline and ownership. The malformed response is never echoed. A request
      // that already lost its slot or overall deadline must not spend another provider call.
      if (decoded.result === "invalid" && owns() && performance.now() < deadline) {
        generated = await generate(
          assembleCharacterPrompt({ ...promptInput, repair: repairInstruction(decoded.summary) }),
        )
        decoded = decodeDialogue({
          text: generated.text,
          expressions: promptInput.expressions,
          fallbackExpression: promptInput.fallbackExpression,
          requestId: input.requestId,
        })
      }

      if (decoded.result === "invalid") throw new InvalidDialogue()

      // A reply that lost its slot or configuration is historical. It is recorded as cancelled, never published. An
      // unloaded owner settles nothing and publishes nothing; recovery owns that pending request.
      if (!owns()) {
        settleLost(input.conversationId, input.requestId, input.config, started)

        return
      }

      if (settle(input.conversationId, input.requestId, "complete", undefined, decoded.dialogue.segments)) {
        provider?.emit("characterDialogue", {
          requestId: input.requestId,
          conversation: input.conversationId,
          revision: input.config.revision,
          pack: input.config.pack,
          dialogue: decoded.dialogue,
        })
        emitStatus({
          requestId: input.requestId,
          conversation: input.conversationId,
          pack: input.config.pack,
          status: "ready",
          revision: input.config.revision,
        })
        conversationsChanged("settled", input.conversationId)

        return
      }

      // A conversation deleted while the reply was in flight is a deliberate removal, not a failed save.
      if (!storedConversation(input.conversationId)) {
        emitStatus({
          requestId: input.requestId,
          conversation: input.conversationId,
          pack: input.config.pack,
          status: "cancelled",
          revision: input.config.revision,
          reason: "cancelled",
        })

        return
      }

      // The result could not be made durable. Publishing it would claim a history the next reload cannot show.
      logFailure(input.requestId, "storage-failure", input.config.revision, started)
      emitStatus({
        requestId: input.requestId,
        conversation: input.conversationId,
        pack: input.config.pack,
        status: "failed",
        revision: input.config.revision,
        reason: "storage-failure",
      })
    } catch (error) {
      const reason =
        error instanceof InvalidDialogue ||
        error instanceof CharacterPackError ||
        error instanceof CharacterGenerationError
          ? classify(error)
          : "provider-error"

      if (!owns()) {
        settleLost(input.conversationId, input.requestId, input.config, started)

        return
      }

      const status = reason === "cancelled" || reason === "interrupted" ? reason : "failed"

      if (!settle(input.conversationId, input.requestId, status, reason)) {
        if (!storedConversation(input.conversationId)) {
          emitStatus({
            requestId: input.requestId,
            conversation: input.conversationId,
            pack: input.config.pack,
            status: "cancelled",
            revision: input.config.revision,
            reason: "cancelled",
          })

          return
        }

        logFailure(input.requestId, "storage-failure", input.config.revision, started)
        emitStatus({
          requestId: input.requestId,
          conversation: input.conversationId,
          pack: input.config.pack,
          status: "failed",
          revision: input.config.revision,
          reason: "storage-failure",
        })

        return
      }

      logFailure(input.requestId, reason, input.config.revision, started)
      emitStatus({
        requestId: input.requestId,
        conversation: input.conversationId,
        pack: input.config.pack,
        status,
        revision: input.config.revision,
        reason,
      })
      conversationsChanged("settled", input.conversationId)
    } finally {
      conversationInFlight.delete(input.conversationId)

      if (activeGenerations.get(input.requestId)?.controller === input.controller)
        activeGenerations.delete(input.requestId)
    }
  }

  provider = ctx.provide(Kurisu, {
    submit: (request) => execution.submit(request),
    interrupt: (request) => execution.interrupt(request),
    getReport: (request) => execution.getReport(request),
    mode: () => mode.value,
    setMode: (next) => mode.set(next),
    inspectServer: (request, caller) => execution.inspect(request.server, caller.signal),
    listRuns: (request) => execution.listRuns(request.cursor),
    getExecution: (request) => execution.getExecution(request.run),
    reconcile: (request) => execution.reconcile(request.run),
    getActivity: (request) => execution.getActivity(request.run, request.session, request.cursor),

    getCharacterConfig: () => characterConfig.value,

    setCharacterConfig: (request) => {
      // A configuration change invalidates every in-flight generation: a late reply must never be published under
      // the new model or pack.
      abortAll()
      narration?.configurationChanged()

      const next = {
        providerID: request.providerID,
        modelID: request.modelID,
        pack: characterConfig.value.pack,
        revision: characterConfig.value.revision + 1,
      }

      characterConfig.set(next)
      provider?.emit("characterConfigChanged", next)

      return next
    },

    getCharacterCapabilities: () => capabilitiesFor(characterConfig.value),

    listCharacterPacks: () => {
      const inventory = discoverCharacterPacks(packRoot)

      return {
        packs: inventory.packs.map((entry) => {
          const loaded = attemptLoad(entry.root)

          return {
            id: entry.manifest.id,
            name: entry.manifest.name,
            version: entry.manifest.version,
            available: loaded !== undefined,
            expressions: Object.keys(entry.manifest.expressions),
            fallbackExpression: entry.manifest.fallbackExpression,
            promptReadiness: {
              core: loaded !== undefined,
              chat: loaded !== undefined,
              live: loaded !== undefined && promptAvailable(loaded.prompts, "live"),
              final: loaded !== undefined && promptAvailable(loaded.prompts, "final"),
            },
            assetAvailability:
              loaded && hasPackAsset(loaded, loaded.manifest.fallbackExpression) ? "available" : "placeholder",
          }
        }),
        selected: characterConfig.value.pack,
        truncated: inventory.truncated,
      }
    },

    getCharacterAsset: (request) => {
      let pack: LoadedPack

      try {
        pack = resolvePack(packRoot, request.pack)
      } catch {
        // The pack cannot be loaded. Its manifest may still be readable; use only that declared fallback, never an
        // invented expression that the pack might not define.
        const known = matchingPacks(packRoot, request.pack.id, request.pack.version)

        if (known.length === 1)
          return {
            result: "unavailable" as const,
            reason: "pack-unavailable" as const,
            fallbackExpression: known[0].manifest.fallbackExpression,
          }

        return { result: "unavailable" as const, reason: "pack-unavailable" as const }
      }

      return readPackAsset(pack, request.expression)
    },

    selectCharacterPack: (request) => {
      const found = matchingPacks(packRoot, request.id, request.version)

      if (found.length === 0) return { result: "rejected", reason: "pack-not-found" }

      if (found.length > 1) return { result: "rejected", reason: "pack-ambiguous" }

      try {
        // Validate the whole pack before persisting it, so a broken prompt is rejected here rather than at generation.
        loadPack(found[0].root)
      } catch (error) {
        ctx.log.write("warn", "kurisu character pack rejected", {
          id: request.id,
          version: request.version,
          kind: error instanceof CharacterPackError ? error.kind : "invalid",
        })

        return { result: "rejected", reason: "pack-invalid" }
      }

      const selected = { id: found[0].manifest.id, version: found[0].manifest.version }
      const current = characterConfig.value

      // Re-selecting the same pack changes nothing and must not invalidate in-flight output.
      if (current.pack.id === selected.id && current.pack.version === selected.version)
        return { result: "selected", config: current }

      // A pack change invalidates every in-flight generation: a reply written for the old persona must not be published.
      abortAll()
      narration?.configurationChanged()

      const next = {
        providerID: current.providerID,
        modelID: current.modelID,
        pack: selected,
        revision: current.revision + 1,
      }

      characterConfig.set(next)
      provider?.emit("characterConfigChanged", next)

      return { result: "selected", config: next }
    },

    listCharacterConversations: () => {
      const recovered = recoverOwnerless()
      const state = recovered.state

      if (!state) return reject("store-unreadable")

      const result = { result: "available" as const, conversations: summarize(state) }
      const degraded = recovered.changed && !recovered.written ? { degraded: "recovery-unwritten" as const } : {}

      return state.activeConversationId
        ? { ...result, activeConversationId: state.activeConversationId, ...degraded }
        : { ...result, ...degraded }
    },

    getCharacterConversation: (request) => {
      const recovered = recoverOwnerless()
      const state = recovered.state

      if (!state) return reject("store-unreadable")

      const conversation = state.conversations.find((item) => item.id === request.conversation)

      if (!conversation) return reject("unknown-conversation")

      const page = conversationPage(conversation, request.before, request.limit)

      if (!page) return reject("unknown-message")

      const result = {
        conversation: conversation.id,
        messages: page.messages,
        complete: page.complete,
      }

      const degraded = recovered.changed && !recovered.written ? { degraded: "recovery-unwritten" as const } : {}

      return {
        result: "available",
        page: page.next ? { ...result, next: page.next } : result,
        ...degraded,
      }
    },

    createCharacterConversation: (request) => {
      const state = conversations.load()

      if (!state) return reject("store-unreadable")

      if (state.conversations.length >= 64) return reject("history-full")

      const created: CharacterConversation = {
        id: newID("ccv"),
        title: request.title,
        messages: [],
        updatedAt: Date.now(),
      }

      const next: CharacterStore = {
        ...state,
        conversations: [...state.conversations, created],
        activeConversationId: created.id,
      }

      if (!withinCharacterBounds(next) || !conversations.save(next)) return reject("storage-failure")

      conversationsChanged("created", created.id)

      return { result: "created", conversation: created.id }
    },

    selectCharacterConversation: (request) => {
      const state = conversations.load()

      if (!state) return reject("store-unreadable")

      if (!state.conversations.some((conversation) => conversation.id === request.conversation))
        return reject("unknown-conversation")

      if (!conversations.save({ ...state, activeConversationId: request.conversation }))
        return reject("storage-failure")

      conversationsChanged("selected", request.conversation)

      return { result: "selected" }
    },

    deleteCharacterConversation: (request) => {
      const state = conversations.load()

      if (!state) return reject("store-unreadable")

      if (!state.conversations.some((conversation) => conversation.id === request.conversation))
        return reject("unknown-conversation")

      for (const generation of activeGenerations.values())
        if (generation.conversation === request.conversation) generation.controller.abort()

      const remaining = state.conversations.filter((conversation) => conversation.id !== request.conversation)

      const next: CharacterStore = {
        version: 2,
        conversations: remaining,
        activeConversationId:
          state.activeConversationId && state.activeConversationId !== request.conversation
            ? state.activeConversationId
            : remaining[0]?.id,
      }

      if (!conversations.save(next)) return reject("storage-failure")

      conversationsChanged("deleted", request.conversation)

      return { result: "deleted" }
    },

    submitCharacterChat: (request) => {
      const config = characterConfig.value

      if (config.providerID === "" || config.modelID === "") return reject("not-configured")

      if (request.text.trim().length === 0) return reject("empty-input")

      const state = conversations.load()

      if (!state) return reject("store-unreadable")

      // A key identifies one attempt desktop-wide. Check it before resolving a conversation or the current pack, so a
      // retry of a settled request returns its original outcome even after the selection became unavailable.
      const existing = findRequest(state, request.requestKey)

      if (existing) {
        if (!existing.user.config || !sameConfiguration(existing.user.config, config))
          return reject("request-conflict")

        if (request.conversation !== undefined && request.conversation !== existing.conversation.id)
          return reject("request-conflict")

        if (existing.user.text !== request.text) return reject("request-conflict")

        if (!existing.user.requestId) return reject("request-conflict")

        const requestId = existing.user.requestId
        const revision = existing.user.config.revision

        if (existing.character?.status === "pending") {
          if (activeGenerations.has(requestId))
            return { result: "joined", requestId, conversation: existing.conversation.id, revision }

          // A pending record with no live owner is the residue of an interrupted process. It is never re-sent.
          if (!settle(existing.conversation.id, requestId, "interrupted", "interrupted"))
            return reject("storage-failure")

          conversationsChanged("settled", existing.conversation.id)

          return {
            result: "settled",
            requestId,
            conversation: existing.conversation.id,
            revision,
            status: "interrupted",
            reason: "interrupted",
          }
        }

        if (!existing.character) return reject("request-conflict")

        const settled = {
          result: "settled" as const,
          requestId,
          conversation: existing.conversation.id,
          revision,
          status: existing.character.status,
        }

        return existing.character.reason ? { ...settled, reason: existing.character.reason } : settled
      }

      let pack: LoadedPack

      try {
        pack = resolvePack(packRoot, config.pack)
      } catch (error) {
        ctx.log.write("warn", "kurisu character pack unavailable", {
          id: config.pack.id,
          version: config.pack.version,
          kind: error instanceof CharacterPackError ? error.kind : "invalid",
        })

        return reject("pack-unavailable")
      }

      const conversation = request.conversation
        ? state.conversations.find((item) => item.id === request.conversation)
        : (state.activeConversationId
            ? state.conversations.find((item) => item.id === state.activeConversationId)
            : undefined)

      if (request.conversation && !conversation) return reject("unknown-conversation")

      if (conversationInFlight.has(conversation?.id ?? "")) return reject("busy")

      // Chat has priority for the next free shared slot; live narration yields instead of blocking a conversation turn.
      if (activeGenerations.size + (narration?.running() ? 1 : 0) >= CHAT_CONCURRENCY) narration?.yieldToChat()

      if (activeGenerations.size >= CHAT_CONCURRENCY) return reject("busy")

      if (!conversation && state.conversations.length >= 64) return reject("history-full")

      const target: CharacterConversation =
        conversation ?? { id: newID("ccv"), messages: [], updatedAt: Date.now() }

      const requestId = newID("ccr")
      const timestamp = Date.now()

      const userMessage: CharacterMessage = {
        id: newID("ccm"),
        role: "user",
        createdAt: timestamp,
        status: "complete",
        text: request.text,
        requestId,
        requestKey: request.requestKey,
        config,
      }

      const pending: CharacterMessage = {
        id: newID("ccm"),
        role: "character",
        createdAt: timestamp,
        status: "pending",
        requestId,
        config,
      }

      const next: CharacterStore = {
        version: 2,
        conversations: (conversation
          ? state.conversations.map((item) =>
              item.id === target.id
                ? { ...item, messages: [...item.messages, userMessage, pending], updatedAt: timestamp }
                : item,
            )
          : [...state.conversations, { ...target, messages: [userMessage, pending], updatedAt: timestamp }]),
        activeConversationId: target.id,
      }

      // Reserve count and the encoded space every live pending reply may need, including the other conversation, before
      // the provider call; an exchange that cannot be stored is never sent.
      if (!withinCharacterBounds(next, new Set([...activeGenerations.keys(), requestId])))
        return reject("history-full")

      const controller = new AbortController()
      conversationInFlight.add(target.id)
      activeGenerations.set(requestId, { controller, conversation: target.id, revision: config.revision })

      if (!conversations.save(next)) {
        activeGenerations.delete(requestId)
        conversationInFlight.delete(target.id)

        return reject("storage-failure")
      }

      // Capture history before appending this turn: the prompt supplies the new user text itself.
      const history = promptHistory(target, requestId)

      emitStatus({
        requestId,
        conversation: target.id,
        pack: config.pack,
        status: "generating",
        revision: config.revision,
      })
      conversationsChanged("admitted", target.id)
      void runChat({
        requestId,
        conversationId: target.id,
        config,
        pack,
        history,
        text: request.text,
        controller,
      })

      return { result: "accepted", requestId, conversation: target.id, revision: config.revision }
    },

    cancelCharacterGeneration: (request) => {
      // The awaiting handler observes the abort and emits one `cancelled`; deleting the entry here would race it.
      activeGenerations.get(request.requestId)?.controller.abort()
    },

    claimCharacterPresentation: (target, caller) => presentation.claim(target, caller.window),
    releaseCharacterPresentation: (request, caller) => presentation.release(request.view, caller.window),
    getCharacterNarration: () => narration?.get() ?? { revision: 0, at: Date.now(), state: "idle", reason: "no-commentary" },
  })

  companionProvider = ctx.provide(KurisuCompanion, {
    state: () => companion.view(),
    pointer: (inside, caller) => companion.pointer(caller.window, inside),
    menu: (_input, caller) => companion.menu(caller.window),
    input: (event) => companion.input(event),
    setEnabled: (enabled) => companion.setEnabled(enabled),
    setDnd: (dnd) => companion.setDnd(dnd),
    summon: () => companion.launcher.summon(),
    dismiss: () => companion.launcher.dismiss(),
    expand: () => companion.launcher.expand(),
    collapse: () => companion.launcher.collapse(),
    submit: (submission) => companion.launcher.submit(submission),
    answer: ({ id, ...reply }) => companion.launcher.answer(id, reply),
    configuration: (configuration, caller) => companion.launcher.report(caller.window, configuration),
    openSession: (target) => companion.launcher.openSession(target),
  })

  // Read-only validation of saved associations, then observation of the verified ones.
  void execution.restore().catch(() => ctx.log.write("error", "kurisu execution restore failed", {}))
}

type CharacterRuntimeError = InvalidDialogue | CharacterPackError | CharacterGenerationError

/** Maps a transport, pack or validator failure to the stable reason the renderer translates. */
function classify(error: CharacterRuntimeError): CharacterFailure {
  if (error instanceof InvalidDialogue) return "invalid-output"

  if (error instanceof CharacterPackError) return error.kind === "too-large" ? "input-too-large" : "pack-unavailable"

  if (error instanceof CharacterGenerationError) {
    switch (error.kind) {
      case "cancelled":
        return "cancelled"
      case "timeout":
        return "timeout"
      case "empty-input":
        return "empty-input"
      case "oversized-input":
        return "input-too-large"
      case "oversized-output":
        return "invalid-output"
      case "endpoint-unavailable":
      case "authentication-failed":
      case "unsupported-model":
        return "provider-unavailable"
      case "provider-error":
        return "provider-error"
    }
  }

  return "provider-error"
}

export default setup
