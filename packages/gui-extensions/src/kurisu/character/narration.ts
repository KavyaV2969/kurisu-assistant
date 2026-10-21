import type { Log, ServerEndpoints } from "../../sdk/main"
import {
  type CharacterNarration,
  type CharacterPackRef,
  type CharacterProviderConfig,
  type ExecutionSnapshot,
  type NarrationReason,
  type Observation,
  type RunId,
  type ServerId,
  type SubmissionId,
} from "../contract"
import { decodeDialogue, type Dialogue } from "./dialogue"
import { CharacterPackError, type LoadedPack } from "./pack"
import { assembleCharacterPrompt, PROMPT_REPAIRS, type PromptContext } from "./prompts"
import { CharacterGenerationError, generateCharacterText } from "./provider"

/** Smallest interval between routine live narration starts, ms. A slow generation retains only the newest candidate. */
export const NARRATION_INTERVAL_MS = 5_000

/** Most live model calls one submission may spend. Exhaustion is skipped narration, not an execution failure. */
export const NARRATION_CALLS = 12

/** One live call's deadline. Shorter than chat: the next progress may supersede it. */
export const NARRATION_TIMEOUT_MS = 20_000

/** Native source identities remembered for deduplication per submission. */
const NARRATION_SEEN = 64

type Commentary = Extract<Observation, { kind: "commentary" }>

/** One reduced narration candidate: its source observation and the material facts that must stay qualified. */
type Candidate = {
  readonly observation: Commentary
  readonly constraints: readonly PromptContext[]
  readonly validity: number
}

/** What a request captured so a late answer can be rejected without trusting wall-clock order. */
type Captured = {
  readonly validity: number
  readonly revision: number
  readonly run: RunId
  readonly submission: SubmissionId
}

type Current = {
  readonly run: RunId
  readonly submission: SubmissionId
  nativeSession: string
  revision: number
  pack: CharacterPackRef
  execution: "running" | "suspended" | "ended" | "unknown"
  connected: boolean
  pendingInteraction: boolean
  failure?: string
  incomplete: boolean
  validity: number
}

export type NarrationOwner = {
  /** Feeds one of C's run snapshots. Synchronous and bounded: it never reads a pack or awaits generation. */
  track(snapshot: ExecutionSnapshot): void
  /** Feeds one live observation. Synchronous and isolated; it never blocks C's factual publication. */
  observe(observation: Observation): void
  /** The current snapshot consumers read. */
  get(): CharacterNarration
  /** A foreground target became visible or hidden; hiding clears queued work. */
  target(visible: boolean): void
  /** The character configuration revision changed. */
  configurationChanged(): void
  /** A chat generation needs the shared slot; narration yields. */
  yieldToChat(): void
  /** Whether a live request holds a generation slot. */
  running(): boolean
  /** Aborts all work; the next instance starts suppressed. */
  dispose(): void
}

export type NarrationInput = {
  readonly endpoints: ServerEndpoints
  readonly server: ServerId
  readonly signal: AbortSignal
  readonly log: Log
  readonly config: () => CharacterProviderConfig
  /** Resolves the configured pack; throws `CharacterPackError` when unavailable. */
  readonly pack: (reference: CharacterPackRef) => LoadedPack
  /** Whether any visible foreground presentation target exists. */
  readonly targetVisible: () => boolean
  /** False while chat uses the whole shared desktop generation cap. */
  readonly sharedSlot: () => boolean
  readonly publish: (value: CharacterNarration) => void
  readonly now?: () => number
  /** Test seam: the transport, defaulting to the production tool-free generate call. */
  readonly generate?: typeof generateCharacterText
}

/**
 * The live narrator: eligibility, one in-flight request, one replaceable pending candidate, interval and call bounds,
 * execution-bound invalidation and a bounded read model. It consumes C's existing snapshots and observations; it has
 * no stream, session controller or durable journal of its own. Completed user-facing commentary is its only model-call
 * category in this slice.
 */
export function createNarration(input: NarrationInput): NarrationOwner {
  const now = () => input.now?.() ?? Date.now()
  let revision = 0
  let current: Current | undefined
  let snapshot: CharacterNarration = { revision: 0, at: now(), state: "idle", reason: "no-commentary" }
  let pending: Candidate | undefined
  let inflight: { readonly controller: AbortController; readonly captured: Captured } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastStart = 0
  let calls = 0
  let seen = new Set<string>()
  let target = false
  let disposed = false

  const identity = (state: Current | undefined) =>
    state ? { run: state.run, submission: state.submission, pack: state.pack } : {}

  const publish = (next: Omit<CharacterNarration, "revision" | "at">) => {
    revision += 1
    snapshot = { ...next, revision, at: now() }
    input.publish(snapshot)
  }

  const same = (a: CharacterNarration, b: Omit<CharacterNarration, "revision" | "at">) =>
    a.state === b.state &&
    a.reason === b.reason &&
    a.run === b.run &&
    a.submission === b.submission &&
    a.source?.message === b.source?.message &&
    a.source?.ordinal === b.source?.ordinal &&
    a.dialogue === b.dialogue

  const show = (next: Omit<CharacterNarration, "revision" | "at">) => {
    if (same(snapshot, next)) return
    publish(next)
  }

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  const stop = () => {
    clearTimer()
    pending = undefined
    inflight?.controller.abort()
    inflight = undefined
  }

  const invalidate = (reason: NarrationReason) => {
    stop()

    if (current) current.validity += 1
    show({ state: "invalidated", reason, ...identity(current) })
  }

  const valid = (captured: Captured) =>
    !disposed &&
    !input.signal.aborted &&
    current !== undefined &&
    current.validity === captured.validity &&
    current.revision === captured.revision &&
    current.run === captured.run &&
    current.submission === captured.submission &&
    current.execution === "running" &&
    current.connected &&
    !current.pendingInteraction &&
    input.config().revision === captured.revision

  /** The fixed material qualifiers that must survive observation reduction. */
  const constraints = (state: Current): PromptContext[] => {
    const values: PromptContext[] = []

    if (state.pendingInteraction)
      values.push({
        source: "interaction",
        text: "A permission or question is waiting for the user; do not imply that work continues or that it was approved.",
        complete: true,
      })

    if (state.failure)
      values.push({
        source: "failure",
        text: `A tool or operation failed: ${state.failure}. Do not claim that it succeeded.`,
        complete: true,
      })

    if (state.incomplete)
      values.push({
        source: "incomplete",
        text: "The observed source was truncated or incomplete; do not claim more than is shown.",
        complete: false,
      })

    return values
  }

  const keyOf = (observation: Commentary) =>
    JSON.stringify([
      observation.source.server,
      observation.source.session,
      observation.message,
      observation.ordinal,
      observation.range.start,
      observation.range.end,
    ])

  const eligible = (observation: Observation): observation is Commentary => {
    if (observation.kind !== "commentary") return false

    if (observation.phase !== "final") return false

    if (observation.delivery !== "live") return false

    if (observation.origin !== "kurisu") return false

    if (!observation.content.complete) return false

    if (observation.content.text.trim().length === 0) return false

    if (observation.association.certainty !== "exact") return false

    if (!current) return false

    if (observation.association.run !== current.run) return false

    if (observation.association.submission !== current.submission) return false

    // Only the run's own session is exactly associated here; child commentary stays factual activity.
    if (observation.source.session !== current.nativeSession) return false

    if (!current.connected || current.execution !== "running" || current.pendingInteraction) return false

    return true
  }

  const candidate = (observation: Commentary) => {
    if (!current || !eligible(observation)) return

    const key = keyOf(observation)

    if (seen.has(key)) return
    seen.add(key)

    if (seen.size > NARRATION_SEEN) {
      const oldest = seen.values().next().value

      if (oldest !== undefined) seen.delete(oldest)
    }

    // One replaceable candidate: newer eligible progress replaces older queued progress instead of appending work.
    pending = { observation, constraints: constraints(current), validity: current.validity }
    schedule()
  }

  const schedule = () => {
    if (disposed || input.signal.aborted) return

    if (inflight || !pending) return

    if (!target || !input.targetVisible()) {
      pending = undefined
      show({ state: "skipped", reason: "no-target", ...identity(current) })

      return
    }

    if (!input.sharedSlot()) {
      pending = undefined
      show({ state: "skipped", reason: "contended", ...identity(current) })

      return
    }

    if (calls >= NARRATION_CALLS) {
      pending = undefined
      show({ state: "skipped", reason: "budget", ...identity(current) })

      return
    }

    const wait = lastStart + NARRATION_INTERVAL_MS - now()

    if (wait > 0) {
      clearTimer()
      timer = setTimeout(() => {
        timer = undefined
        schedule()
      }, wait)

      return
    }

    void start()
  }

  const start = async () => {
    const next = pending
    const state = current

    if (!next || !state) return
    pending = undefined

    if (!valid({ validity: next.validity, revision: state.revision, run: state.run, submission: state.submission })) {
      show({ state: "skipped", reason: "superseded", ...identity(state) })

      return
    }

    const config = input.config()

    const captured: Captured = {
      validity: next.validity,
      revision: config.revision,
      run: state.run,
      submission: state.submission,
    }

    const controller = new AbortController()
    const signal = AbortSignal.any([input.signal, controller.signal])

    inflight = { controller, captured }
    lastStart = now()
    calls += 1
    show({ state: "pending", ...identity(state) })

    // Generation starts outside ingestion; nothing below can escape into C's publisher.
    await Promise.resolve()
      .then(async () => {
        const pack = input.pack(config.pack)
        const observations = [next.observation]

        const prompt = assembleCharacterPrompt({
          prompts: pack.prompts,
          mode: "live",
          observations,
          constraints: next.constraints,
          expressions: Object.keys(pack.manifest.expressions),
          fallbackExpression: pack.manifest.fallbackExpression,
        })

        if (PROMPT_REPAIRS.live !== 0) throw new Error("live narration must never repair")

        if (signal.aborted) return

        const generated = await (input.generate ?? generateCharacterText)({
          endpoints: input.endpoints,
          server: input.server,
          prompt,
          model: { providerID: config.providerID, modelID: config.modelID },
          signal,
          timeoutMs: NARRATION_TIMEOUT_MS,
          requestId: `knr_${crypto.randomUUID()}`,
        })

        // Live output gets zero repair requests: one decode, then skip.
        const decoded = decodeDialogue({
          text: generated.text,
          expressions: Object.keys(pack.manifest.expressions),
          fallbackExpression: pack.manifest.fallbackExpression,
          requestId: generated.requestId,
        })

        if (decoded.result === "invalid") {
          if (valid(captured)) show({ state: "skipped", reason: "invalid-output", ...identity(state) })

          return
        }

        if (!valid(captured)) {
          if (snapshot.state !== "invalidated") show({ state: "invalidated", reason: "superseded", ...identity(state) })

          return
        }

        accepted(
          decoded.dialogue,
          pack.manifest.id,
          pack.manifest.version,
          state,
          {
            server: next.observation.source.server,
            session: next.observation.source.session,
            message: next.observation.message,
            ordinal: next.observation.ordinal,
            range: next.observation.range,
          },
        )
      })
      .catch((error: Error) => {
        if (valid(captured)) show({ state: "skipped", reason: classify(error), ...identity(state) })

        if (!(error instanceof CharacterGenerationError) && !(error instanceof CharacterPackError) && !disposed)
          input.log.write("warn", "kurisu live narration failed", {})
      })
      .finally(() => {
        if (inflight?.controller === controller) inflight = undefined

        if (pending) schedule()
      })
  }

  const accepted = (
    dialogue: Dialogue,
    id: string,
    version: string,
    state: Current,
    source: NonNullable<CharacterNarration["source"]>,
  ) => {
    show({
      state: "ready",
      run: state.run,
      submission: state.submission,
      pack: { id, version },
      source,
      dialogue,
    })
  }

  const reset = () => {
    stop()
    current = undefined
    seen = new Set()
    calls = 0
  }

  return {
    track(next) {
      if (disposed || input.signal.aborted) return

      const submission = next.submission

      if (!submission) {
        reset()
        show({ state: "idle", reason: "no-commentary" })

        return
      }

      if (!current || current.run !== next.run || current.submission !== submission.id) {
        // A new submission supersedes queued and in-flight work; deduplication and budget start again.
        const had = current !== undefined
        reset()
        current = {
          run: next.run,
          submission: submission.id,
          nativeSession: next.native.session ?? "",
          revision: input.config().revision,
          pack: input.config().pack,
          execution: next.execution.state === "running" ? "running" : "suspended",
          connected: next.connection.state === "connected",
          pendingInteraction: next.interactions.some((item) => item.status.state === "pending"),
          incomplete: next.gaps.length > 0,
          validity: 0,
        }

        if (had) show({ state: "idle", reason: "superseded", ...identity(current) })

        return
      }

      const wasPending = current.pendingInteraction
      const wasConnected = current.connected
      const wasExecution = current.execution

      current.nativeSession = next.native.session ?? current.nativeSession
      current.execution = phaseOf(next.execution.state)
      current.connected = next.connection.state === "connected"
      current.pendingInteraction = next.interactions.some((item) => item.status.state === "pending")
      current.incomplete = next.gaps.length > 0
      current.revision = input.config().revision
      current.pack = input.config().pack

      // Only material changes invalidate; routine snapshot revisions do not starve a slow narrator.
      if (current.pendingInteraction && !wasPending) return invalidate("interaction-pending")

      if (!current.connected && wasConnected) return invalidate("disconnected")

      if ((current.execution === "unknown" || current.execution === "suspended") && wasExecution === "running")
        return invalidate("disconnected")

      if (current.execution === "ended") return invalidate("terminal")

      if (next.interruption) return invalidate("terminal")
    },
    observe(observation) {
      if (disposed || input.signal.aborted) return

      if (observation.delivery !== "live") return

      if (observation.kind === "commentary") {
        try {
          candidate(observation)
        } catch {
          if (!disposed) input.log.write("warn", "kurisu live narration candidate failed", {})
        }

        return
      }

      if (observation.kind === "tool" && observation.phase === "failed") {
        // Work that assumed this tool succeeded is no longer current.
        if (current) {
          current.failure = observation.error?.type ?? observation.name
          invalidate("superseded")
        }

        return
      }

      if (observation.kind === "interaction" && observation.status.state === "pending") {
        invalidate("interaction-pending")

        return
      }

      if (observation.kind === "execution") {
        if (observation.change === "ended") invalidate("terminal")
        else if (observation.change === "suspended" || observation.change === "unknown") invalidate("disconnected")
      }
    },
    get() {
      return snapshot
    },
    target(visible) {
      if (visible === target) return
      target = visible

      if (!visible) invalidate("no-target")
    },
    configurationChanged() {
      if (inflight || pending || snapshot.state === "ready") invalidate("configuration-changed")
    },
    yieldToChat() {
      if (inflight || pending) invalidate("contended")
    },
    running() {
      return inflight !== undefined
    },
    dispose() {
      disposed = true
      stop()
      clearTimer()

      if (current) current.validity += 1
    },
  }
}

/** The narrator's phase for a native execution state: only `running` is narratable. */
function phaseOf(state: ExecutionSnapshot["execution"]["state"]): Current["execution"] {
  switch (state) {
    case "running":
      return "running"
    case "suspended":
      return "suspended"
    case "ended":
      return "ended"
    default:
      return "unknown"
  }
}

function classify(error: Error): NarrationReason {
  if (error instanceof CharacterPackError) return error.kind === "too-large" ? "budget" : "provider-unavailable"

  if (error instanceof CharacterGenerationError) {
    switch (error.kind) {
      case "cancelled":
        return "cancelled"
      case "timeout":
        return "timeout"
      case "endpoint-unavailable":
      case "authentication-failed":
      case "unsupported-model":
      case "provider-error":
        return "provider-unavailable"
      case "empty-input":
      case "oversized-input":
      case "oversized-output":
        return "not-ready"
    }
  }

  return "provider-unavailable"
}
