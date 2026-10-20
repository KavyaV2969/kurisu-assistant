import path from "node:path"
import type { IpcProvider } from "../sdk"
import type { MainSetup } from "../sdk/main"
import { Kurisu, ServerId } from "./contract"
import type {
  CharacterConversation,
  CharacterGenerationStatus,
  CharacterMessage,
  CharacterPackRef,
} from "./contract"
import { createExecution } from "./execution/execution"
import { capabilitiesFor } from "./character/capabilities"
import { CharacterPackError, discoverCharacterPacks, loadPack } from "./character/pack"
import type { LoadedPack } from "./character/pack"
import { assembleCharacterPrompt } from "./character/prompts"
import { CharacterGenerationError, generateCharacterText } from "./character/provider"
import type { CharacterGenerationErrorKind } from "./character/provider"
import type definition from "./index"

/** The desktop's canonical local server id, as `ServerRef.id` and `ServerEndpoints.get` use it. */
const LocalServer = ServerId.make("sidecar")

/**
 * Where packs may live, most explicit first. `KURISU_CHARACTERS_DIR` overrides the bundled roots for development and
 * diagnostics; `cwd` is only a development fallback and has no meaning in a packaged app.
 */
const packRoots = () =>
  [
    process.env.KURISU_CHARACTERS_DIR,
    process.resourcesPath ? path.join(process.resourcesPath, "characters") : undefined,
    path.join(process.cwd(), "characters"),
  ].flatMap((root) => (root ? [path.resolve(root)] : []))

const matchingPacks = (id: string, version?: string) =>
  discoverCharacterPacks(packRoots()).filter(
    (entry) => entry.manifest.id === id && (version === undefined || entry.manifest.version === version),
  )

/** Resolves one configured pack, requiring a unique match and a fully valid pack. */
const resolvePack = (reference: CharacterPackRef): LoadedPack => {
  const found = matchingPacks(reference.id, reference.version)

  if (found.length === 0) throw new CharacterPackError("missing", "character pack not found")

  if (found.length > 1) throw new CharacterPackError("ambiguous", "character pack id is ambiguous")

  return loadPack(found[0].root)
}

const buildPrompt = (pack: LoadedPack, history: readonly CharacterMessage[], text: string) =>
  assembleCharacterPrompt({ prompts: pack.prompts, mode: "chat", history, text })

const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode
  const characterConfig = ctx.stores.characterConfig
  const conversations = ctx.stores.characterConversations
  const characterCapabilities = ctx.stores.characterCapabilities
  let provider: IpcProvider<typeof Kurisu.spec> | undefined

  const execution = createExecution({
    store: ctx.stores.executionReferences,
    endpoints: ctx.serverEndpoints,
    mode: () => mode.value,
    signal: ctx.scope.signal,
    log: ctx.log,
    emit: {
      snapshot: (snapshot) => provider?.emit("executionChanged", snapshot),
      observation: (observation) => provider?.emit("observation", observation),
    },
  })

  const activeGenerations = new Map<string, AbortController>()
  const conversationInFlight = new Set<string>()

  characterCapabilities.set(capabilitiesFor(characterConfig.value))

  // Losing the instance must not leave a fetch running against a dead Ipc. The scope signal already aborts the
  // combined request signal; this also clears the map so nothing settles against an unloaded extension.
  ctx.scope.addFinalizer(() => {
    for (const controller of activeGenerations.values()) controller.abort()
    activeGenerations.clear()
  })

  const emitStatus = (requestId: string, status: CharacterGenerationStatus, revision: number, reason?: string) => {
    provider?.emit("characterGenerationChanged", { requestId, status, revision, reason })
  }

  /** Diagnostics only: never the prompt, the credential or a provider message. */
  const logGeneration = (requestId: string, kind: CharacterGenerationErrorKind, revision: number, started: number) => {
    ctx.log.write("error", "kurisu character generation failed", {
      requestId,
      kind,
      revision,
      durationMs: Math.round(performance.now() - started),
    })
  }

  const getConversation = (id: string) => conversations.value.conversations.find((item) => item.id === id)

  const appendMessage = (conversationId: string, message: CharacterMessage) => {
    conversations.update((draft) => {
      // SAFETY: the store hands a deep-mutable draft of the schema it was declared with; this cast restates that
      // shape so the message array can be pushed to.
      const mutable = draft as { conversations: Array<{ id: string; messages: CharacterMessage[]; updatedAt: number }> }
      const target = mutable.conversations.find((item) => item.id === conversationId)

      if (!target) return
      target.messages.push(message)
      target.updatedAt = Date.now()
    })
  }

  const ensureConversation = (id?: string) => {
    if (id) {
      const existing = getConversation(id)

      if (existing) return existing
    }

    const created: CharacterConversation = {
      id: `ccv_${crypto.randomUUID()}`,
      messages: [],
      updatedAt: Date.now(),
    }

    conversations.update((draft) => {
      // SAFETY: the store hands a deep-mutable draft of the schema it was declared with; this cast restates it.
      const mutable = draft as { conversations: CharacterConversation[]; activeConversationId?: string }
      mutable.conversations.push(created)
      mutable.activeConversationId = created.id
    })

    return created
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
      for (const controller of activeGenerations.values()) controller.abort()

      const next = {
        providerID: request.providerID,
        modelID: request.modelID,
        pack: characterConfig.value.pack,
        revision: characterConfig.value.revision + 1,
      }

      characterConfig.set(next)
      characterCapabilities.set(capabilitiesFor(next))

      return next
    },

    getCharacterCapabilities: () => characterCapabilities.value,

    listCharacterPacks: () => ({
      packs: discoverCharacterPacks(packRoots()).map((entry) => {
        let available = true

        try {
          loadPack(entry.root)
        } catch {
          available = false
        }

        return {
          id: entry.manifest.id,
          name: entry.manifest.name,
          version: entry.manifest.version,
          available,
        }
      }),
      selected: characterConfig.value.pack,
    }),

    selectCharacterPack: (request) => {
      const found = matchingPacks(request.id, request.version)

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

      // A pack change invalidates every in-flight generation: a reply written for the old persona must not be published.
      for (const controller of activeGenerations.values()) controller.abort()

      const next = {
        providerID: characterConfig.value.providerID,
        modelID: characterConfig.value.modelID,
        pack: { id: found[0].manifest.id, version: found[0].manifest.version },
        revision: characterConfig.value.revision + 1,
      }

      characterConfig.set(next)
      characterCapabilities.set(capabilitiesFor(next))

      return { result: "selected", config: next }
    },

    listCharacterConversations: () => conversations.value,

    createCharacterConversation: (request) => {
      const created = ensureConversation()

      if (request.title) {
        conversations.update((draft) => {
          // SAFETY: the store hands a deep-mutable draft of the schema it was declared with; this cast restates it.
          const mutable = draft as { conversations: CharacterConversation[]; activeConversationId?: string }
          const target = mutable.conversations.find((item) => item.id === created.id)

          if (target) {
            // SAFETY: the draft is deep-mutable and `title` is an optional field of the stored conversation.
            const titled = target as { title?: string }

            titled.title = request.title
          }
        })
      }

      return { conversation: created.id }
    },

    selectCharacterConversation: (request) => {
      conversations.update((draft) => {
        // SAFETY: the store hands a deep-mutable draft of the schema it was declared with; this cast restates it.
        const mutable = draft as { conversations: CharacterConversation[]; activeConversationId?: string }
        mutable.activeConversationId = request.conversation
      })
    },

    submitCharacterChat: async (request, caller) => {
      const config = characterConfig.value
      const requestId = request.requestKey
      const configRevision = config.revision

      if (config.providerID === "" || config.modelID === "") {
        emitStatus(requestId, "unavailable", config.revision, "character provider not configured")

        return { result: "rejected", reason: "character provider not configured" }
      }

      const existing = conversations.value.conversations.find((item) =>
        item.messages.some((message) => message.requestId === requestId),
      )

      if (existing) {
        emitStatus(requestId, "ready", config.revision)

        return { result: "duplicate", requestId, conversation: existing.id, revision: config.revision }
      }

      let pack: LoadedPack

      try {
        pack = resolvePack(config.pack)
      } catch (error) {
        ctx.log.write("warn", "kurisu character pack unavailable", {
          id: config.pack.id,
          version: config.pack.version,
          kind: error instanceof CharacterPackError ? error.kind : "invalid",
        })
        emitStatus(requestId, "unavailable", config.revision, "pack-unavailable")

        return { result: "rejected", reason: "pack-unavailable" }
      }

      const conversation = ensureConversation(request.conversation)

      if (conversationInFlight.has(conversation.id)) {
        return { result: "rejected", reason: "conversation busy" }
      }

      conversationInFlight.add(conversation.id)
      const controller = new AbortController()
      activeGenerations.set(requestId, controller)

      const combinedSignal = caller?.signal
        ? AbortSignal.any([ctx.scope.signal, caller.signal, controller.signal])
        : AbortSignal.any([ctx.scope.signal, controller.signal])

      const userMessage: CharacterMessage = {
        id: `ccm_${crypto.randomUUID()}`,
        role: "user",
        text: request.text,
        createdAt: Date.now(),
        status: "complete",
      }

      // Capture history before appending this turn: the prompt supplies the new user text itself.
      const history = (getConversation(conversation.id)?.messages ?? []).slice()

      appendMessage(conversation.id, userMessage)

      emitStatus(requestId, "generating", config.revision)

      try {
        const prompt = buildPrompt(pack, history, request.text)

        const generated = await generateCharacterText({
          endpoints: ctx.serverEndpoints,
          server: LocalServer,
          prompt,
          model: { providerID: config.providerID, modelID: config.modelID },
          signal: combinedSignal,
          requestId,
        })

        // The slot and the configuration are both part of the identity: a reply that lost either is historical.
        const current =
          activeGenerations.get(requestId) === controller &&
          characterConfig.value.revision === configRevision &&
          !combinedSignal.aborted

        if (!current) {
          appendMessage(conversation.id, {
            id: `ccm_${crypto.randomUUID()}`,
            role: "character",
            text: "",
            createdAt: Date.now(),
            requestId,
            status: "cancelled",
          })
          emitStatus(requestId, "cancelled", config.revision)

          return { result: "rejected", reason: "cancelled" }
        }

        const characterMessage: CharacterMessage = {
          id: `ccm_${crypto.randomUUID()}`,
          role: "character",
          text: generated.text,
          expression: "neutral",
          createdAt: Date.now(),
          requestId,
          status: "complete",
        }

        appendMessage(conversation.id, characterMessage)

        provider?.emit("characterDialogue", {
          requestId,
          conversation: conversation.id,
          revision: config.revision,
          dialogue: { segments: [{ text: generated.text, expression: "neutral" }] },
        })
        emitStatus(requestId, "ready", config.revision)

        return { result: "accepted", requestId, conversation: conversation.id, revision: config.revision }
      } catch (error) {
        const kind =
          error instanceof CharacterPackError
            ? error.kind === "too-large"
              ? "oversized-input"
              : "pack-invalid"
            : error instanceof CharacterGenerationError
              ? error.kind
              : "provider-error"

        appendMessage(conversation.id, {
          id: `ccm_${crypto.randomUUID()}`,
          role: "character",
          text: "",
          createdAt: Date.now(),
          requestId,
          status: kind === "cancelled" ? "cancelled" : "failed",
        })
        emitStatus(requestId, kind === "cancelled" ? "cancelled" : "failed", config.revision, kind)

        return { result: "rejected", reason: kind }
      } finally {
        conversationInFlight.delete(conversation.id)

        if (activeGenerations.get(requestId) === controller) activeGenerations.delete(requestId)
      }
    },

    generateCharacter: async (request, caller) => {
      const config = characterConfig.value
      const requestId = crypto.randomUUID()
      const configRevision = config.revision

      if (config.providerID === "" || config.modelID === "") {
        emitStatus(requestId, "unavailable", config.revision, "unavailable")

        return { result: "failed", requestId, reason: "unavailable" }
      }

      const controller = new AbortController()
      activeGenerations.set(requestId, controller)

      const combinedSignal = caller?.signal
        ? AbortSignal.any([ctx.scope.signal, caller.signal, controller.signal])
        : AbortSignal.any([ctx.scope.signal, controller.signal])

      const started = performance.now()

      emitStatus(requestId, "generating", config.revision)

      try {
        const generated = await generateCharacterText({
          endpoints: ctx.serverEndpoints,
          server: LocalServer,
          prompt: request.text,
          model: { providerID: config.providerID, modelID: config.modelID },
          signal: combinedSignal,
          requestId,
        })

        // Accept only while this request still owns the slot and the configuration it started under is current.
        const current =
          activeGenerations.get(requestId) === controller &&
          characterConfig.value.revision === configRevision &&
          !combinedSignal.aborted

        if (!current) {
          emitStatus(requestId, "cancelled", config.revision)

          return { result: "failed", requestId, reason: "cancelled" }
        }

        emitStatus(requestId, "ready", config.revision)

        return { result: "ready", requestId, revision: config.revision, text: generated.text }
      } catch (error) {
        const kind = error instanceof CharacterGenerationError ? error.kind : "provider-error"
        logGeneration(requestId, kind, config.revision, started)

        if (kind === "cancelled") {
          emitStatus(requestId, "cancelled", config.revision, kind)

          return { result: "failed", requestId, reason: kind }
        }

        emitStatus(requestId, "failed", config.revision, kind)

        return { result: "failed", requestId, reason: kind }
      } finally {
        if (activeGenerations.get(requestId) === controller) activeGenerations.delete(requestId)
      }
    },

    cancelCharacterGeneration: (request) => {
      // The awaiting handler observes the abort and emits one `cancelled`; deleting the entry here would race it.
      activeGenerations.get(request.requestId)?.abort()
    },
  })

  void execution.restore().catch(() => ctx.log.write("error", "kurisu execution restore failed", {}))
}

export default setup