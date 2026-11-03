import { Schema } from "effect"
import { createAgentSettings } from "./agent-main"
import path from "node:path"
import type { IpcProvider } from "../sdk"
import type { MainSetup } from "../sdk/main"
import { KurisuCompanion } from "./companion/contract"
import { loadNative } from "./companion/native"
import { createCompanion } from "./companion/owner"
import { createQuitService } from "./companion/quit-service"
import { Kurisu, ServerId } from "./contract"
import type {
  CharacterConversation,
  CharacterFailure,
  CharacterGenerationStatus,
  CharacterMemoryFailure,
  CharacterMessage,
  CharacterPackRef,
  CharacterPackSummary,
  CharacterProviderConfig,
  MemoryScope,
  PendingCharacterSend,
} from "./contract"
import { SubmissionKey } from "./contract"
import { createExecution } from "./execution/execution"
import { createNarration } from "./character/narration"
import { createCharacterMemory } from "./character/memory"
import { createGenerationSlots, type GenerationSlot } from "./character/scheduler"
import { createPresentation } from "./character/presentation"
import { capabilitiesFor } from "./character/capabilities"
import { createCharacterUsage } from "./character/usage"
import { call, connect, decoded as decodedCall } from "./native"
import {
  CharacterPackError,
  discoverCharacterPacks,
  hasPackAsset,
  loadPack,
  promptAvailable,
  readPackAsset,
} from "./character/pack"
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
  type CharacterRequestRecord,
} from "./character/store"
import type { CharacterStore } from "./contract"
import type definition from "./index"

/** The desktop's canonical local server id, as `ServerRef.id` and `ServerEndpoints.get` use it. */
const LocalServer = ServerId.make("sidecar")

/** One chat request may take this long, including the single repair attempt. */
const CHAT_DEADLINE_MS = DEFAULT_TIMEOUT_MS + 15_000

/** How long chat waits for a physical generation slot before answering `busy`. */
const CHAT_QUEUE_MS = 8_000

/** Desktop-wide concurrent generations. A single conversation is always limited to one. */
const CHAT_CONCURRENCY = 2

/** Most model options one listing returns; the reply reports `truncated` beyond this. */
const CHARACTER_MODEL_LIST = 512

const CHARACTER_PROVIDER_LIST = 256

/** The model fields main reads from the service's model routes. Settings, headers and bodies are dropped at decode. */
const ServiceModel = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  providerID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  name: Schema.String.check(Schema.isMaxLength(256)),
  enabled: Schema.Boolean,
})

type ServiceModel = typeof ServiceModel.Type

const ServiceModels = Schema.Struct({ data: Schema.Array(ServiceModel) })

const ServiceDefaultModel = Schema.Struct({ data: Schema.NullOr(ServiceModel) })

/** The integrations a key can be entered for, as OpenCode's Providers settings list them. */
const ServiceIntegrations = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
      name: Schema.String.check(Schema.isMaxLength(256)),
      methods: Schema.Array(Schema.Struct({ type: Schema.String })),
      connections: Schema.Array(Schema.Struct({})),
    }),
  ),
})

/** The provider fields main needs to find where its key is stored. */
const ServiceProvider = Schema.Struct({
  data: Schema.Struct({
    id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    integrationID: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
  }),
})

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

const matchingPacks = (roots: readonly string[], id: string, version?: string) => {
  const inventory = discoverCharacterPacks(roots)

  return {
    found: inventory.packs.filter(
      (entry) => entry.manifest.id === id && (version === undefined || entry.manifest.version === version),
    ),
    truncated: inventory.truncated,
  }
}

/**
 * Resolves one configured pack, requiring a unique match and a fully valid pack. A truncated discovery cannot prove
 * uniqueness: a duplicate may be hidden beyond the inventory bound, so resolution fails instead of guessing.
 */
const resolvePack = (roots: readonly string[], reference: CharacterPackRef): LoadedPack => {
  const { found, truncated } = matchingPacks(roots, reference.id, reference.version)

  if (truncated) throw new CharacterPackError("ambiguous", "character pack uniqueness is unknown: discovery truncated")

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
  const pendingSend = ctx.stores.characterPendingSend
  const conversations = createCharacterStore(ctx.stores.characterConversations, ctx.log)
  const memory = createCharacterMemory(ctx.stores.characterMemory, ctx.log)
  const packRoot = packRoots(ctx.build.packaged)
  let provider: IpcProvider<typeof Kurisu.spec> | undefined
  let companionProvider: IpcProvider<typeof KurisuCompanion.spec> | undefined
  let narration: ReturnType<typeof createNarration> | undefined
  const agentSettings = createAgentSettings(ctx, (revision) => provider?.emit("agentPreferencesChanged", { revision }))

  // One capacity authority for Chat, Final and Live. Chat preempts optional narration; a slot is released only when
  // the request's transport finalizer runs.
  const slots = createGenerationSlots({ limit: CHAT_CONCURRENCY })

  // Optional-work switches and the hourly request limit, plus main's in-memory request counters (B10).
  const characterSettings = ctx.stores.characterSettings
  const usage = createCharacterUsage({ limit: () => characterSettings.value.hourlyRequestLimit })

  // One foreground presentation target for every window: readable dialogue is never limited, fresh cues and sound are.
  const presentation = createPresentation({
    windows: ctx.windows,
    changed: (value) => provider?.emit("characterPresentationChanged", value),
    visible: (value) => {
      ctx.log.write("debug", "kurisu presentation target", {
        mode: value?.mode ?? null,
        generation: value?.generation ?? null,
      })
      narration?.target(
        value === undefined || value.mode !== "agent"
          ? undefined
          : {
              mode: "agent",
              run: value.run,
              submission: value.submission,
              generation: value.generation,
            },
      )
    },
  })

  // The companion's single state machine and taskbar window (docs/companion). It reads C's live observations below.
  const companion = createCompanion({
    surfaces: ctx.surfaces,
    windows: ctx.windows,
    prefs: ctx.stores.companion,
    // A packaged app's service is its own (desktop lifecycle/configure.ts); a development one may be shared.
    service: ctx.build.packaged
      ? createQuitService({
          endpoint: () => ctx.serverEndpoints.get("sidecar"),
          stop: () => import("@opencode/client/service").then(({ Service }) => Service.stop()),
        })
      : undefined,
    failed: () => ctx.log.write("warn", "kurisu could not stop the background service at quit", {}),
    native: () =>
      loadNative(process.platform, (error) => ctx.log.write("warn", "kurisu companion native unavailable", { error })),
    signal: ctx.scope.signal,
    t: (key) => ctx.t(key),
    changed: () => companionProvider?.changed(),
    open: (request, window) => companionProvider?.emit("open", request, window),
    forward: (request, window) => companionProvider?.emit("forward", request, window),
    session: (target, window) => companionProvider?.emit("session", target, window),
    agentSettings: () => agentSettings.openAgentSettings(),
    narration: () =>
      narration?.get() ?? {
        revision: 0,
        at: Date.now(),
        state: "idle",
        reason: "no-commentary",
        generation: 0,
        configRevision: characterConfig.value.revision,
      },
  })

  const execution = createExecution({
    store: ctx.stores.executionReferences,
    endpoints: ctx.serverEndpoints,
    mode: () => mode.value,
    signal: ctx.scope.signal,
    log: ctx.log,
    emit: {
      snapshot: (snapshot) => {
        // A narrator or companion adapter fault stays here; C's factual publication always reaches the windows.
        try {
          narration?.track(snapshot)
        } catch {
          ctx.log.write("warn", "kurisu live narration tracking failed", {})
        }

        try {
          companion.track(snapshot)
        } catch {
          ctx.log.write("warn", "kurisu companion tracking failed", {})
        }

        provider?.emit("executionChanged", snapshot)
      },
      observation: (observation) => {
        try {
          companion.observe(observation)
        } catch {
          ctx.log.write("warn", "kurisu companion observation failed", {})
        }

        provider?.emit("observation", observation)
      },
    },
  })

  /** Memory is read fresh for every chat admission; a deleted record is already absent from the next prompt. */
  const memoryPrompt = (pack: CharacterPackRef, conversation?: string) =>
    memory.prompt({
      pack,
      conversation,
      latest: (reference) => {
        const reply = execution.getReport({ run: reference.run, submission: reference.submission })

        return reply.result === "available" && reply.report.id === reference.report ? reply.report.version : undefined
      },
    })

  const activeGenerations = new Map<
    string,
    {
      readonly controller: AbortController
      readonly conversation: string
      readonly revision: number
      readonly slot: GenerationSlot
    }
  >()

  const conversationInFlight = new Set<string>()

  narration = createNarration({
    endpoints: ctx.serverEndpoints,
    server: LocalServer,
    signal: ctx.scope.signal,
    log: ctx.log,
    config: () => characterConfig.value,
    pack: (reference) => resolvePack(packRoot, reference),
    slots,
    settings: () => characterSettings.value,
    usage,
    // Reads C's exact report version; never a second report implementation and never an unversioned "latest".
    report: (request) => execution.getReport(request),
    publish: (value) => {
      // Outcome categories only, for diagnosing optional narration: never text, prompts or source bodies.
      ctx.log.write("debug", "kurisu narration state", { state: value.state, reason: value.reason ?? null })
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
    for (const generation of activeGenerations.values()) {
      generation.controller.abort()
      generation.slot.release()
    }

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

  /** A record's scope must name something that exists here before it can affect a prompt. */
  const scopeFailure = (scope: MemoryScope): CharacterMemoryFailure | undefined => {
    if (scope.kind === "conversation") {
      if (!storedConversation(scope.conversation)) return "unknown-conversation"

      return undefined
    }

    if (scope.kind === "pack") {
      const { found, truncated } = matchingPacks(packRoot, scope.pack.id, scope.pack.version)

      if (truncated || found.length !== 1) return "unknown-record"
    }

    return undefined
  }

  const memoryChanged = (reason: "saved" | "deleted" | "pinned" | "unpinned" | "trimmed", id?: string) =>
    provider?.emit("characterMemoryChanged", id ? { reason, id } : { reason })

  /**
   * The reply for a key that is already recorded. It checks identity before anything else, so a retry after a
   * configuration or selection change never sends again. A pending record without a live owner is the residue of an
   * interrupted process and is settled as interrupted rather than re-sent.
   */
  const existingReply = (
    existing: CharacterRequestRecord,
    request: { readonly conversation?: string; readonly text: string },
    config: CharacterProviderConfig,
  ) => {
    if (!existing.user.config || !sameConfiguration(existing.user.config, config)) return reject("request-conflict")

    if (request.conversation !== undefined && request.conversation !== existing.conversation.id)
      return reject("request-conflict")

    if (existing.user.text !== request.text) return reject("request-conflict")

    if (!existing.user.requestId) return reject("request-conflict")

    const requestId = existing.user.requestId
    const revision = existing.user.config.revision

    if (existing.character?.status === "pending") {
      if (activeGenerations.has(requestId))
        return { result: "joined" as const, requestId, conversation: existing.conversation.id, revision }

      if (!settle(existing.conversation.id, requestId, "interrupted", "interrupted")) return reject("storage-failure")

      conversationsChanged("settled", existing.conversation.id)

      return {
        result: "settled" as const,
        requestId,
        conversation: existing.conversation.id,
        revision,
        status: "interrupted" as const,
        reason: "interrupted" as const,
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

  /**
   * Records a reply that lost its slot or configuration. An unloaded owner returns without writing or emitting: the
   * next instance's recovery settles its pending request. Only deliberate deletion is not treated as a failed save.
   */
  const settleLost = (conversationId: string, requestId: string, config: CharacterProviderConfig, started: number) => {
    if (ctx.scope.signal.aborted) return

    if (!settle(conversationId, requestId, "cancelled", "cancelled") && storedConversation(conversationId)) {
      logFailure(requestId, "storage-failure", config.revision, started)
      emitStatus({
        requestId,
        conversation: conversationId,
        pack: config.pack,
        status: "failed",
        revision: config.revision,
        reason: "storage-failure",
      })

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
      memory: memoryPrompt(input.config.pack, input.conversationId),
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
        meter: usage.meter("chat"),
      })

    try {
      let generated = await generate(assembleCharacterPrompt(promptInput))

      let decoded = decodeDialogue({
        text: generated.text,
        expressions: promptInput.expressions,
        fallbackExpression: promptInput.fallbackExpression,
        requestId: input.requestId,
      })

      if (decoded.result === "invalid") usage.invalidOutput("chat")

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

        if (decoded.result === "invalid") usage.invalidOutput("chat")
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

      const generation = activeGenerations.get(input.requestId)

      if (generation?.controller === input.controller) {
        activeGenerations.delete(input.requestId)
        // Capacity is released only when this request's transport finalizer runs, never on cancellation intent.
        generation.slot.release()
      }
    }
  }

  provider = ctx.provide(Kurisu, {
    ...agentSettings,
    submit: (request) => execution.submit(request),
    interrupt: (request) => execution.interrupt(request),
    // The same calls OpenCode's own prompts make. The observer drops the answered request from the next snapshot.
    answerInteraction: async (request, caller) => {
      const connection = connect(ctx.serverEndpoints, request.server)

      if (!connection) return { result: "rejected" as const, reason: "unavailable" as const }

      const signal = AbortSignal.any([ctx.scope.signal, caller.signal])

      const answered = await call((inner) => {
        if (request.kind === "permission")
          return connection.client.permission.reply(
            { sessionID: request.session, requestID: request.request, decision: request.decision },
            { signal: inner },
          )

        if (request.kind === "question")
          return connection.client.session.form.reply(
            { sessionID: request.session, formID: request.form, answer: request.answer },
            { signal: inner },
          )

        return connection.client.session.form.cancel({ sessionID: request.session, formID: request.form }, { signal: inner })
      }, signal)

      if (!answered.ok)
        return {
          result: "rejected" as const,
          // Already answered or withdrawn: OpenCode declares the request missing or the form settled.
          reason:
            answered.missing ||
            answered.rejected ||
            (answered.cause.kind === "declared" && /NotFound|AlreadySettled/.test(answered.cause.tag))
              ? ("gone" as const)
              : ("unavailable" as const),
        }

      // The decision, never the request's details or answer text.
      ctx.log.write("info", "kurisu interaction answered", {
        kind: request.kind,
        decision: request.kind === "permission" ? request.decision : undefined,
      })

      return { result: "answered" as const }
    },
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

    getCharacterSettings: () => characterSettings.value,

    setCharacterSettings: (request) => {
      const previous = characterSettings.value
      characterSettings.set(request)

      // Turning narration off stops its in-flight and queued work now; it never touches execution or reports.
      if ((previous.liveNarration && !request.liveNarration) || (previous.finalNarration && !request.finalNarration))
        narration?.settingsChanged()

      return request
    },

    getCharacterUsage: () => usage.snapshot(),

    listCharacterModels: async (_request, caller) => {
      const connection = connect(ctx.serverEndpoints, LocalServer)

      if (!connection) return { result: "unavailable" as const }

      const signal = AbortSignal.any([ctx.scope.signal, caller.signal])

      const [listed, fallback, integrations] = await Promise.all([
        call((inner) => connection.client.model.list(undefined, { signal: inner }), signal).then((answer) =>
          decodedCall(answer, ServiceModels),
        ),
        call((inner) => connection.client.model.default(undefined, { signal: inner }), signal).then((answer) =>
          decodedCall(answer, ServiceDefaultModel),
        ),
        call((inner) => connection.client.integration.list(undefined, { signal: inner }), signal).then((answer) =>
          decodedCall(answer, ServiceIntegrations),
        ),
      ])

      if (!listed.ok) return { result: "unavailable" as const }

      // Only identity and display name leave main: provider settings, headers and request bodies stay behind.
      const option = (model: ServiceModel) => ({ providerID: model.providerID, modelID: model.id, name: model.name })
      const enabled = listed.value.data.filter((model) => model.enabled)
      const execution = fallback.ok && fallback.value.data ? option(fallback.value.data) : undefined

      // Providers that take an API key; a provider's models are listed only once it is connected.
      const providers = integrations.ok
        ? integrations.value.data
            .filter((item) => item.methods.some((method) => method.type === "key"))
            .slice(0, CHARACTER_PROVIDER_LIST)
            .map((item) => ({ id: item.id, name: item.name, connected: item.connections.length > 0 }))
        : []

      const reply = {
        result: "listed" as const,
        models: enabled.slice(0, CHARACTER_MODEL_LIST).map(option),
        truncated: enabled.length > CHARACTER_MODEL_LIST,
        providers,
      }

      return execution ? { ...reply, execution } : reply
    },

    setCharacterProviderKey: async (request, caller) => {
      const connection = connect(ctx.serverEndpoints, LocalServer)

      if (!connection) return { result: "rejected" as const, reason: "unavailable" as const }

      const signal = AbortSignal.any([ctx.scope.signal, caller.signal])

      const provider = decodedCall(
        await call(
          (inner) => connection.client.provider.get({ providerID: request.providerID }, { signal: inner }),
          signal,
        ),
        ServiceProvider,
      )

      // A provider that was never connected is not known yet; its integration of the same id still takes the key.
      const unconnected =
        !provider.ok && provider.rejected
          ? decodedCall(
              await call(
                (inner) => connection.client.integration.get({ integrationID: request.providerID }, { signal: inner }),
                signal,
              ),
              Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
            ).ok
          : false

      if (!provider.ok && !unconnected)
        return {
          result: "rejected" as const,
          reason: provider.rejected || provider.missing ? ("provider-unknown" as const) : ("unavailable" as const),
        }

      // A provider may share its credential with another integration, as OpenCode's own Providers settings resolve it.
      const integrationID = provider.ok
        ? (provider.value.data.integrationID ?? provider.value.data.id)
        : request.providerID

      const saved = await call(
        (inner) => connection.client.integration.connect.key({ integrationID, key: request.key }, { signal: inner }),
        signal,
      )

      if (!saved.ok) return { result: "rejected" as const, reason: saved.rejected ? ("refused" as const) : ("unavailable" as const) }

      // The provider id only: never the key.
      ctx.log.write("info", "kurisu character provider key saved", { providerID: request.providerID })

      return { result: "saved" as const }
    },

    listCharacterPacks: () => {
      const inventory = discoverCharacterPacks(packRoot)

      return {
        packs: inventory.packs.map((entry) => {
          const loaded = attemptLoad(entry.root)

          const summary: CharacterPackSummary = {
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

          return entry.manifest.emoji ? { ...summary, emoji: entry.manifest.emoji } : summary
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
        const { found, truncated } = matchingPacks(packRoot, request.pack.id, request.pack.version)

        // A truncated inventory cannot prove which pack a duplicate names, so no declared fallback is trusted either.
        if (!truncated && found.length === 1)
          return {
            result: "unavailable" as const,
            reason: "pack-unavailable" as const,
            fallbackExpression: found[0].manifest.fallbackExpression,
          }

        return { result: "unavailable" as const, reason: "pack-unavailable" as const }
      }

      return readPackAsset(pack, request.expression)
    },

    listCharacterMemory: (request) => memory.list(request.kind),

    upsertCharacterPreference: (request) => {
      const invalid = scopeFailure(request.scope)

      if (invalid) return { result: "rejected", reason: invalid }

      const result = memory.upsertPreference(request)

      if (result.result === "rejected") return result

      memoryChanged("saved", result.record.id)
      result.trimmed.forEach((id) => memoryChanged("trimmed", id))

      return { result: "saved", record: result.record }
    },

    rememberCharacterFact: (request) => {
      const invalid = scopeFailure(request.scope)

      if (invalid) return { result: "rejected", reason: invalid }

      const result = memory.rememberFact(request)

      if (result.result === "rejected") return result

      memoryChanged("saved", result.record.id)
      result.trimmed.forEach((id) => memoryChanged("trimmed", id))

      return { result: "saved", record: result.record }
    },

    deleteCharacterMemory: (request) => {
      const result = memory.remove(request.id)

      if (result.result === "rejected") return result

      memoryChanged("deleted", request.id)
      result.trimmed.forEach((id) => memoryChanged("trimmed", id))

      return { result: "deleted" }
    },

    pinCharacterReport: (request) => {
      const reply = execution.getReport({
        run: request.run,
        submission: request.submission,
        version: request.version,
      })

      // The exact version must still be readable; a newer version is never substituted.
      if (
        reply.result !== "available" ||
        reply.report.id !== request.report ||
        reply.report.version !== request.version
      )
        return { result: "rejected", reason: "report-unavailable" }

      const scope: MemoryScope = request.scope ?? { kind: "global" }
      const invalid = scopeFailure(scope)

      if (invalid) return { result: "rejected", reason: invalid }

      const result = memory.pin({
        run: request.run,
        submission: request.submission,
        report: reply.report,
        scope,
      })

      if (result.result === "rejected") return result

      memoryChanged("pinned", result.record.id)
      result.trimmed.forEach((id) => memoryChanged("trimmed", id))

      return { result: "pinned", record: result.record }
    },

    unpinCharacterReport: (request) => {
      const result = memory.unpin(request.id)

      if (result.result === "rejected") return result

      memoryChanged("unpinned", request.id)

      return { result: "unpinned" }
    },

    selectCharacterPack: (request) => {
      const { found, truncated } = matchingPacks(packRoot, request.id, request.version)

      // Selection must be provable; a partial inventory could hide a duplicate beyond the bound.
      if (truncated) return { result: "rejected", reason: "pack-ambiguous" }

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

      // A pending admission into the deleted conversation can never be retried; clear it so it does not block sends.
      if (pendingSend.value.send?.conversation === request.conversation) pendingSend.set({ send: null })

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

      // Conversation-scoped memory cannot outlive its conversation; global and pack records stay.
      const forgotten = memory.forgetConversation(request.conversation)

      if (forgotten.result === "deleted") forgotten.removed.forEach((id) => memoryChanged("deleted", id))

      conversationsChanged("deleted", request.conversation)

      return { result: "deleted" }
    },

    submitCharacterChat: async (request) => {
      const config = characterConfig.value

      if (config.providerID === "" || config.modelID === "") return reject("not-configured")

      if (request.text.trim().length === 0) return reject("empty-input")

      const state = conversations.load()

      if (!state) return reject("store-unreadable")

      // A key identifies one attempt desktop-wide. Check it before resolving a conversation or the current pack, so a
      // retry of a settled request returns its original outcome even after the selection became unavailable.
      const existing = findRequest(state, request.requestKey)

      if (existing) return existingReply(existing, request, config)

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
        : state.activeConversationId
          ? state.conversations.find((item) => item.id === state.activeConversationId)
          : undefined

      if (request.conversation && !conversation) return reject("unknown-conversation")

      if (conversationInFlight.has(conversation?.id ?? "")) return reject("busy")

      // Two chat requests already own the desktop slots: a third is refused immediately. Otherwise chat takes a free
      // slot or preempts optional narration, waiting within a bounded deadline rather than exceeding the cap.
      if (activeGenerations.size >= CHAT_CONCURRENCY) return reject("busy")

      const reservation =
        slots.tryReserve("chat") ??
        (await (async () => {
          narration?.yieldToChat()

          return slots.reserve("chat", AbortSignal.any([ctx.scope.signal, AbortSignal.timeout(CHAT_QUEUE_MS)]))
        })())

      if (!reservation) return reject(ctx.scope.signal.aborted ? "cancelled" : "busy")

      if (ctx.scope.signal.aborted) {
        reservation.release()

        return reject("cancelled")
      }

      // The wait may have outlived the store we checked: reload before writing so a concurrent send, selection or
      // deletion is never overwritten by a stale snapshot.
      const checked = conversations.load()

      if (!checked) {
        reservation.release()

        return reject("store-unreadable")
      }

      const raced = findRequest(checked, request.requestKey)

      if (raced) {
        reservation.release()

        return existingReply(raced, request, config)
      }

      const selected = request.conversation
        ? checked.conversations.find((item) => item.id === request.conversation)
        : checked.activeConversationId
          ? checked.conversations.find((item) => item.id === checked.activeConversationId)
          : undefined

      if (request.conversation && !selected) {
        reservation.release()

        return reject("unknown-conversation")
      }

      if (conversationInFlight.has(selected?.id ?? "")) {
        reservation.release()

        return reject("busy")
      }

      if (!selected && checked.conversations.length >= 64) {
        reservation.release()

        return reject("history-full")
      }

      const target: CharacterConversation = selected ?? { id: newID("ccv"), messages: [], updatedAt: Date.now() }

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
        conversations: selected
          ? checked.conversations.map((item) =>
              item.id === target.id
                ? { ...item, messages: [...item.messages, userMessage, pending], updatedAt: timestamp }
                : item,
            )
          : [...checked.conversations, { ...target, messages: [userMessage, pending], updatedAt: timestamp }],
        activeConversationId: target.id,
      }

      // Reserve count and the encoded space every live pending reply may need, including the other conversation, before
      // the provider call; an exchange that cannot be stored is never sent.
      if (!withinCharacterBounds(next, new Set([...activeGenerations.keys(), requestId]))) {
        reservation.release()

        return reject("history-full")
      }

      const controller = new AbortController()
      conversationInFlight.add(target.id)
      activeGenerations.set(requestId, {
        controller,
        conversation: target.id,
        revision: config.revision,
        slot: reservation,
      })

      if (!conversations.save(next)) {
        activeGenerations.delete(requestId)
        conversationInFlight.delete(target.id)
        reservation.release()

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

    beginCharacterSend: (request) => {
      const existing = pendingSend.value.send

      // An unresolved admission owns its exact key until an explicit retry or discard. It is never replaced.
      if (existing) return { result: "pending" as const, send: existing }

      const config = characterConfig.value

      if (config.providerID === "" || config.modelID === "") return reject("not-configured")

      if (request.text.trim().length === 0) return reject("empty-input")

      try {
        // Reject an unusable configured pack before creating or selecting a conversation for this admission.
        resolvePack(packRoot, config.pack)
      } catch (error) {
        ctx.log.write("warn", "kurisu character pack unavailable", {
          id: config.pack.id,
          version: config.pack.version,
          kind: error instanceof CharacterPackError ? error.kind : "invalid",
        })

        return reject("pack-unavailable")
      }

      const state = conversations.load()

      if (!state) return reject("store-unreadable")

      const selected = request.conversation
        ? state.conversations.find((item) => item.id === request.conversation)
        : state.activeConversationId
          ? state.conversations.find((item) => item.id === state.activeConversationId)
          : undefined

      if (request.conversation && !selected) return reject("unknown-conversation")

      if (!selected && state.conversations.length >= 64) return reject("history-full")

      const target: CharacterConversation = selected ?? { id: newID("ccv"), messages: [], updatedAt: Date.now() }

      if (!selected) {
        const next: CharacterStore = {
          ...state,
          conversations: [...state.conversations, target],
          activeConversationId: target.id,
        }

        if (!withinCharacterBounds(next) || !conversations.save(next)) return reject("storage-failure")
        conversationsChanged("created", target.id)
      }

      const send: PendingCharacterSend = {
        requestKey: SubmissionKey.make(crypto.randomUUID()),
        text: request.text,
        conversation: target.id,
        revision: config.revision,
      }

      // Main storage writes reach the database before this returns: a lost reply or a renderer reload recovers this key.
      pendingSend.set({ send })

      return { result: "prepared" as const, send }
    },

    confirmCharacterSend: (request) => {
      if (pendingSend.value.send?.requestKey === request.requestKey) pendingSend.set({ send: null })
    },

    abandonCharacterSend: (request) => {
      if (pendingSend.value.send?.requestKey === request.requestKey) pendingSend.set({ send: null })
    },

    getCharacterPendingSend: () => pendingSend.value.send ?? null,

    cancelCharacterGeneration: (request) => {
      // The awaiting handler observes the abort and emits one `cancelled`; deleting the entry here would race it. Its
      // physical slot stays occupied until that transport finalizer runs.
      activeGenerations.get(request.requestId)?.controller.abort()
    },

    claimCharacterPresentation: (target, caller) => presentation.claim(target, caller.window),
    releaseCharacterPresentation: (request, caller) => presentation.release(request.view, caller.window),
    getCharacterNarration: (request) =>
      narration?.get(request) ?? {
        revision: 0,
        at: Date.now(),
        state: "idle",
        reason: "no-commentary",
        generation: 0,
        configRevision: characterConfig.value.revision,
      },
    requestCharacterNarration: (request) => {
      const result = narration?.request(request)

      if (!result) return { result: "rejected" as const, reason: "not-ready" as const }

      if (result === "started") return { result: "started" as const }

      if (result === "pending") return { result: "pending" as const }

      if (result === "ready") return { result: "ready" as const }

      return { result: "rejected" as const, reason: result.rejected }
    },
  })

  companionProvider = ctx.provide(KurisuCompanion, {
    state: () => companion.view(),
    pointer: (inside, caller) => companion.pointer(caller.window, inside),
    menu: (_input, caller) => companion.menu(caller.window),
    openSettings: () => companion.openSettings(),
    move: (point, caller) => companion.move(caller.window, point),
    moved: (point, caller) => companion.moved(caller.window, point),
    input: (event) => companion.input(event),
    setEnabled: (enabled) => companion.setEnabled(enabled),
    setDnd: (dnd) => companion.setDnd(dnd),
    summon: (_input, caller) => companion.summonFrom(caller.window),
    dismiss: () => companion.launcher.dismiss(),
    expand: () => companion.launcher.expand(),
    collapse: () => companion.launcher.collapse(),
    submit: (submission) => companion.launcher.submit(submission),
    answer: ({ id, ...reply }) => companion.launcher.answer(id, reply),
    configuration: (configuration, caller) => companion.launcher.report(caller.window, configuration),
    openSession: (target) => companion.launcher.openSession(target),
    setQuiet: (quiet) => companion.setQuiet(quiet),
    setThresholds: (thresholds) => companion.setThresholds(thresholds),
    setShortcut: (accelerator) => companion.setShortcut(accelerator),
    setMotion: (motion) => companion.setMotion(motion),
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
      case "limit-reached":
        return "limit-reached"
    }
  }

  return "provider-error"
}

export default setup
