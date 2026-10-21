import type { Log, ServerEndpoints } from "../../sdk/main"
import {
  type CharacterNarration,
  type CharacterPackRef,
  type CharacterProviderConfig,
  type CharacterSettings,
  type ExecutionSnapshot,
  type GetReportReply,
  type GetReportRequest,
  type NarrationReason,
  type NarrationSource,
  type Observation,
  type ObservationStatus,
  type Report,
  type ReportId,
  type RunId,
  type ServerId,
  type SubmissionId,
} from "../contract"
import { decodeDialogue, type Dialogue } from "./dialogue"
import { CharacterPackError, type LoadedPack } from "./pack"
import {
  assembleCharacterPrompt,
  PROMPT_OBSERVATIONS,
  PROMPT_REPAIRS,
  repairInstruction,
  type PromptContext,
} from "./prompts"
import { CharacterGenerationError, generateCharacterText } from "./provider"
import type { GenerationSlot, GenerationSlots } from "./scheduler"
import type { createCharacterUsage } from "./usage"

/** Smallest interval between routine live narration starts, ms. A slow generation retains only the newest candidate. */
export const NARRATION_INTERVAL_MS = 5_000

/** Most live model calls one submission may spend. Exhaustion is skipped narration, not an execution failure. */
export const NARRATION_CALLS = 30

/** One live call's deadline. Shorter than chat: the next progress may supersede it. */
export const NARRATION_TIMEOUT_MS = 20_000

/** One final attempt's deadline, covering its one permitted structural repair. */
export const FINAL_TIMEOUT_MS = 45_000

/** Automatic final attempts per submission across rapid report revisions. */
export const FINAL_AUTOMATIC_VERSIONS = 2

/** How long final narration waits for a physical slot before reporting contention. */
export const FINAL_SLOT_WAIT_MS = 4_000

/** Native source identities remembered for deduplication per submission. */
const NARRATION_SEEN = 64

/** Submissions whose bounded bookkeeping this process keeps. Older, non-presented scopes are dropped first. */
const NARRATION_SCOPES = 8

/** Explicit request keys remembered per submission so a repeated click reuses the same attempt. */
const NARRATION_REQUESTS = 8

type Commentary = Extract<Observation, { kind: "commentary" }>

type ReportObservation = Extract<Observation, { kind: "report" }>

/** The typed foreground target. `chat` presentation never narrates; Agent work names its exact run/submission. */
export type NarrationTarget = {
  readonly mode: "chat" | "agent"
  readonly conversation?: string
  readonly run?: RunId
  readonly submission?: SubmissionId
  /** The presentation generation the claim was granted at. */
  readonly generation: number
}

type LiveCandidate = {
  readonly kind: "live"
  /** The newest commentary; the narration's source identity. */
  readonly observation: Commentary
  /** Commentary that arrived while this candidate waited, oldest first, narrated together with it. */
  readonly earlier: readonly Commentary[]
  readonly constraints: readonly PromptContext[]
  readonly validity: number
}

type FinalCandidate = {
  readonly kind: "final"
  readonly report: Report
  readonly requestKey: string
  readonly previous: readonly string[]
  readonly validity: number
  /** An announced report spends the bounded automatic budget; a deliberate request does not. */
  readonly automatic: boolean
}

type Candidate = LiveCandidate | FinalCandidate

/** What a request captured so a late answer can be rejected without trusting wall-clock order. */
type Captured = {
  readonly kind: "live" | "final"
  readonly validity: number
  readonly revision: number
  readonly targetEpoch: number
  readonly requestKey: string
  readonly run: RunId
  readonly submission: SubmissionId
}

type Inflight = {
  readonly controller: AbortController
  readonly captured: Captured
  readonly slot: GenerationSlot
  /** An automatic final attempt, charged to the automatic budget when it started. */
  readonly automatic: boolean
}

type Waiting = { readonly report: ReportId; readonly version: number }

type Scope = {
  readonly run: RunId
  readonly submission: SubmissionId
  nativeSession: string
  revision: number
  pack: CharacterPackRef
  execution: "running" | "suspended" | "ended" | "unknown"
  connected: boolean
  ready: boolean
  origin: ObservationStatus["origin"]
  reconciliation: ObservationStatus["reconciliation"]["state"]
  interruption: boolean
  pendingInteraction: boolean
  failure?: string
  incomplete: boolean
  validity: number
  finalValidity: number
  calls: number
  lastStart: number
  automaticVersions: number
  /** The newest report version announced for this submission; an out-of-order older announcement is ignored. */
  finalVersion?: number
  /** The newest exact report announcement, kept while this task is in the background so returning can enqueue one attempt. */
  report?: { readonly report: ReportId; readonly version: number; readonly state: "ready" | "incomplete" }
  /** The newest report version a final attempt actually started for; a background task never retries it. */
  finalAttempted?: number
  seen: Set<string>
  finalSeen: Set<string>
  requests: Set<string>
  waiting?: Waiting
  pending?: Candidate
  inflight?: Inflight
  preserving: boolean
  shown?: "live" | "final"
  shownReport?: { readonly report: ReportId; readonly version: number }
  narration: CharacterNarration
  timer?: ReturnType<typeof setTimeout>
  at: number
}

/** The result of one deliberate final-narration request. */
export type NarrationRequestResult = "started" | "pending" | "ready" | { readonly rejected: NarrationReason }

export type NarrationOwner = {
  /** Feeds one of C's run snapshots. Synchronous and bounded: it never reads a pack or awaits generation. */
  track(snapshot: ExecutionSnapshot): void
  /** Feeds one live observation. Synchronous and isolated; it never blocks C's factual publication. */
  observe(observation: Observation): void
  /** The narration read model for one exact run/submission, else the current foreground target. */
  get(query?: { readonly run?: RunId; readonly submission?: SubmissionId }): CharacterNarration
  /** Sets the typed foreground target. A snapshot from another task can never select it. */
  target(target: NarrationTarget | undefined): void
  /** The character configuration revision changed. */
  configurationChanged(): void
  /** A chat generation needs the shared slots; optional narration yields. */
  yieldToChat(): void
  /** Requests a deliberate final attempt for one exact report version. */
  request(request: {
    readonly run: RunId
    readonly submission: SubmissionId
    readonly report: ReportId
    readonly version: number
    readonly requestKey: string
  }): NarrationRequestResult
  /** Whether any physical generation request is outstanding. */
  running(): boolean
  /** The narration switches changed; work for a mode that is now off stops with `disabled`. */
  settingsChanged(): void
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
  /** The one capacity authority shared with chat. */
  readonly slots: GenerationSlots
  /** Reads C's exact report version. Synchronous in main; never a second report implementation. */
  readonly report: (request: GetReportRequest) => GetReportReply
  readonly publish: (value: CharacterNarration) => void
  /** The user's narration switches. Off skips new automatic work; a deliberate final request still runs. */
  readonly settings: () => CharacterSettings
  /** Main's request meter and counters, shared with chat. */
  readonly usage: ReturnType<typeof createCharacterUsage>
}

type Next = Omit<CharacterNarration, "revision" | "at" | "generation" | "configRevision">

/**
 * The character narrator. It keeps bounded state per run/submission, so a routine snapshot from another task cannot
 * select the foreground task, reset another task's budget or contaminate its prompt. Only a live, managed, exactly
 * associated report announcement can start automatic final narration; only a live, managed, exactly associated
 * completed commentary can start live narration. Completed user-facing commentary and one final report explanation are
 * its only model-call categories. Chat, final and live share one physical slot authority (see `scheduler.ts`).
 */
export function createNarration(input: NarrationInput): NarrationOwner {
  const now = () => Date.now()
  const scopes = new Map<string, Scope>()
  let revision = 0
  let target: NarrationTarget | undefined
  let targetEpoch = 0
  let disposed = false

  const keyOf = (run: RunId, submission: SubmissionId) => `${run}\n${submission}`

  const configRevision = () => input.config().revision

  const idle = (run?: RunId, submission?: SubmissionId): CharacterNarration => {
    const value: CharacterNarration = {
      revision: 0,
      at: now(),
      generation: target?.generation ?? 0,
      configRevision: configRevision(),
      state: "idle",
      reason: "no-commentary",
    }

    if (run === undefined) return value

    return submission === undefined ? { ...value, run } : { ...value, run, submission }
  }

  const find = (run: RunId, submission: SubmissionId) => scopes.get(keyOf(run, submission))

  const isTarget = (scope: Scope) =>
    target !== undefined &&
    target.mode === "agent" &&
    target.run === scope.run &&
    target.submission === scope.submission

  const identity = (scope: Scope) => ({ run: scope.run, submission: scope.submission, pack: scope.pack })

  const sameSource = (left: NarrationSource | undefined, right: NarrationSource | undefined) => {
    if (left === undefined || right === undefined) return left === right

    if (left.kind !== right.kind) return false

    if (left.kind === "final" && right.kind === "final")
      return left.report === right.report && left.version === right.version && left.revision === right.revision

    if (left.kind === "live" && right.kind === "live")
      return (
        left.message === right.message &&
        left.ordinal === right.ordinal &&
        left.server === right.server &&
        left.session === right.session &&
        left.range.start === right.range.start &&
        left.range.end === right.range.end
      )

    return false
  }

  const same = (current: CharacterNarration, next: Next) =>
    current.state === next.state &&
    current.reason === next.reason &&
    current.run === next.run &&
    current.submission === next.submission &&
    current.request === next.request &&
    sameSource(current.source, next.source) &&
    current.dialogue === next.dialogue

  const publish = (scope: Scope, next: Next) => {
    revision += 1

    const value: CharacterNarration = {
      ...next,
      revision,
      at: now(),
      generation: target?.generation ?? 0,
      configRevision: scope.revision,
    }

    scope.narration = value

    if (isTarget(scope)) input.publish(value)
  }

  const show = (scope: Scope, next: Next) => {
    if (same(scope.narration, next)) return

    if ((next.state === "skipped" || next.state === "invalidated") && next.reason) input.usage.skipped(next.reason)
    publish(scope, next)
  }

  const publishIdle = (run?: RunId, submission?: SubmissionId) => {
    revision += 1
    input.publish({ ...idle(run, submission), revision, at: now() })
  }

  const clearTimer = (scope: Scope) => {
    if (scope.timer !== undefined) clearTimeout(scope.timer)
    scope.timer = undefined
  }

  const stopInflight = (scope: Scope, kind?: "live" | "final") => {
    if (!scope.inflight) return

    if (kind !== undefined && scope.inflight.captured.kind !== kind) return
    scope.inflight.controller.abort()
  }

  const supersede = (scope: Scope, reason: NarrationReason, announce = true) => {
    clearTimer(scope)
    const wasActive = scope.shown !== undefined || scope.narration.state === "pending" || scope.inflight !== undefined
    stopInflight(scope)
    scope.pending = undefined
    scope.validity += 1
    scope.finalValidity += 1

    if (announce && wasActive && isTarget(scope))
      show(scope, { state: "invalidated", reason, ...identity(scope) })
  }

  const invalidateLive = (scope: Scope, reason: NarrationReason) => {
    clearTimer(scope)
    const wasActive = scope.shown === "live" || scope.narration.state === "pending"
    stopInflight(scope, "live")

    if (scope.pending?.kind === "live") scope.pending = undefined
    scope.validity += 1

    // A ready final explanation is report content, not live progress: a later live invalidation does not replace it.
    if (isTarget(scope) && wasActive && scope.shown !== "final")
      show(scope, { state: "invalidated", reason, ...identity(scope) })
  }

  const supersedeFinal = (scope: Scope, reason: NarrationReason) => {
    const wasActive = scope.shown === "final" || scope.narration.state === "pending"
    stopInflight(scope, "final")

    if (scope.pending?.kind === "final") scope.pending = undefined
    scope.finalValidity += 1

    if (isTarget(scope) && wasActive) {
      if (scope.shown === "final") {
        scope.shown = undefined
        scope.shownReport = undefined
      }

      show(scope, { state: "invalidated", reason, ...identity(scope) })
    }
  }

  const trim = () => {
    while (scopes.size > NARRATION_SCOPES) {
      const victim = [...scopes.values()]
        .filter((scope) => !isTarget(scope) && !scope.inflight)
        .sort((left, right) => left.at - right.at)[0]

      if (!victim) return
      scopes.delete(keyOf(victim.run, victim.submission))
    }
  }

  const constraints = (scope: Scope): PromptContext[] => {
    const values: PromptContext[] = []

    if (scope.pendingInteraction)
      values.push({
        source: "interaction",
        text: "A permission or question is waiting for the user; do not imply that work continues or that it was approved.",
        complete: true,
      })

    if (scope.failure)
      values.push({
        source: "failure",
        text: `A tool or operation failed: ${scope.failure}. Do not claim that it succeeded.`,
        complete: true,
      })

    if (scope.incomplete)
      values.push({
        source: "incomplete",
        text: "The observed source was truncated or incomplete; do not claim more than is shown.",
        complete: false,
      })

    return values
  }

  const observationKey = (observation: Commentary) =>
    JSON.stringify([
      observation.source.server,
      observation.source.session,
      observation.message,
      observation.ordinal,
      observation.range.start,
      observation.range.end,
    ])

  const liveEligible = (scope: Scope, observation: Commentary) =>
    observation.phase === "final" &&
    observation.delivery === "live" &&
    observation.origin === "kurisu" &&
    observation.content.complete &&
    observation.content.text.trim().length > 0 &&
    observation.association.certainty === "exact" &&
    observation.association.run === scope.run &&
    observation.association.submission === scope.submission &&
    observation.source.session === scope.nativeSession &&
    scope.execution === "running" &&
    scope.connected &&
    scope.ready &&
    scope.origin === "managed" &&
    !scope.pendingInteraction

  const previous = (scope: Scope) =>
    scope.narration.state === "ready" && scope.narration.dialogue
      ? scope.narration.dialogue.segments.map((segment) => segment.text)
      : []

  const candidate = (scope: Scope, observation: Commentary) => {
    if (!isTarget(scope) || !liveEligible(scope, observation)) return

    // Live narration switched off: nothing is queued or shown, and the factual activity stays as it is.
    if (!input.settings().liveNarration) {
      input.usage.skipped("disabled")

      return
    }

    // Final explanation supersedes routine Live work for the same submission: a live candidate never replaces it.
    if (scope.pending?.kind === "final" || scope.inflight?.captured.kind === "final") return

    if (scope.shown === "final" || (scope.narration.state === "ready" && scope.narration.source?.kind === "final"))
      return

    const key = observationKey(observation)

    if (scope.seen.has(key)) return
    scope.seen.add(key)

    if (scope.seen.size > NARRATION_SEEN) {
      const oldest = scope.seen.values().next().value

      if (oldest !== undefined) scope.seen.delete(oldest)
    }

    // One live candidate at a time, but nothing the agent said is dropped: newer progress joins the waiting candidate,
    // so her next line covers everything since the last one (bounded by the prompt's observation limit).
    const earlier =
      scope.pending?.kind === "live"
        ? [...scope.pending.earlier, scope.pending.observation].slice(-(PROMPT_OBSERVATIONS - 1))
        : []

    scope.pending = { kind: "live", observation, earlier, constraints: constraints(scope), validity: scope.validity }
    schedule(scope)
  }

  const schedule = (scope: Scope) => {
    if (disposed || input.signal.aborted || !isTarget(scope) || scope.inflight || scope.preserving) return
    clearTimer(scope)

    const next = scope.pending

    if (!next) return

    if (next.kind === "live") {
      if (scope.calls >= NARRATION_CALLS) {
        scope.pending = undefined
        show(scope, { state: "skipped", reason: "budget", ...identity(scope) })

        return
      }

      const wait = scope.lastStart + NARRATION_INTERVAL_MS - now()

      if (wait > 0) {
        scope.timer = setTimeout(() => {
          scope.timer = undefined
          schedule(scope)
        }, wait)

        return
      }

      const slot = input.slots.tryReserve("live")

      if (!slot) {
        scope.pending = undefined
        show(scope, { state: "skipped", reason: "contended", ...identity(scope) })

        return
      }

      void start(scope, next, slot)

      return
    }

    // Automatic final narration switched off: the factual report stays; a deliberate request still runs.
    if (next.automatic && !input.settings().finalNarration) {
      scope.pending = undefined
      show(scope, { state: "skipped", reason: "disabled", ...identity(scope) })

      return
    }

    // Final waits a bounded time for a physical slot; a newer revision keeps only the newest candidate.
    if (next.automatic && scope.automaticVersions >= FINAL_AUTOMATIC_VERSIONS) {
      scope.pending = undefined
      // A newer report supersedes the older explanation; exhaustion is explicit rather than leaving stale text current.
      supersedeFinal(scope, "budget")

      if (isTarget(scope)) show(scope, { state: "skipped", reason: "budget", ...identity(scope) })

      return
    }

    scope.preserving = true
    const wait = AbortSignal.any([input.signal, AbortSignal.timeout(FINAL_SLOT_WAIT_MS)])

    void input.slots.reserve("final", wait).then((slot) => {
      scope.preserving = false

      if (!slot) {
        if (scope.pending === next) {
          scope.pending = undefined
          show(scope, { state: "skipped", reason: "contended", ...identity(scope) })
        } else if (scope.pending && isTarget(scope)) {
          schedule(scope)
        }

        return
      }

      if (scope.pending !== next || !isTarget(scope) || disposed) {
        slot.release()

        if (scope.pending && isTarget(scope)) schedule(scope)

        return
      }

      void start(scope, next, slot)
    })
  }

  const valid = (scope: Scope, captured: Captured) =>
    !disposed &&
    !input.signal.aborted &&
    isTarget(scope) &&
    targetEpoch === captured.targetEpoch &&
    scope.revision === captured.revision &&
    input.config().revision === captured.revision &&
    (captured.kind === "final" ? scope.finalValidity === captured.validity : scope.validity === captured.validity) &&
    (captured.kind === "final" ||
      (scope.execution === "running" &&
        scope.connected &&
        scope.ready &&
        scope.origin === "managed" &&
        !scope.pendingInteraction))

  const start = async (scope: Scope, next: Candidate, slot: GenerationSlot) => {
    if (scope.inflight || !isTarget(scope)) return slot.release()
    scope.pending = undefined

    const config = input.config()

    const captured: Captured = {
      kind: next.kind,
      validity: next.validity,
      revision: config.revision,
      targetEpoch,
      requestKey: next.kind === "final" ? next.requestKey : `knr_${crypto.randomUUID()}`,
      run: scope.run,
      submission: scope.submission,
    }

    if (!valid(scope, captured)) return slot.release()

    const controller = new AbortController()
    const signal = AbortSignal.any([input.signal, controller.signal])

    scope.inflight = { controller, captured, slot, automatic: next.kind === "final" && next.automatic }
    scope.shown = next.kind
    scope.shownReport =
      next.kind === "final" ? { report: next.report.id, version: next.report.version } : undefined

    if (next.kind === "live") {
      scope.lastStart = now()
      scope.calls += 1
    } else {
      scope.finalAttempted = Math.max(scope.finalAttempted ?? 0, next.report.version)

      if (next.automatic) scope.automaticVersions += 1
    }

    const source: NarrationSource | undefined =
      next.kind === "live"
        ? {
            kind: "live",
            server: next.observation.source.server,
            session: next.observation.source.session,
            message: next.observation.message,
            ordinal: next.observation.ordinal,
            range: next.observation.range,
          }
        : {
            kind: "final",
            report: next.report.id,
            version: next.report.version,
            revision: next.report.revision,
          }

    show(scope, { state: "pending", ...identity(scope), source, request: captured.requestKey })

    const finish = () => {
      if (scope.inflight?.controller === controller) scope.inflight = undefined

      if (captured.kind === "final") scope.requests.delete(captured.requestKey)

      slot.release()

      if (!disposed && isTarget(scope) && scope.pending) schedule(scope)
    }

    if (next.kind === "live") {
      await runLive(scope, next, captured, controller, signal, config, source).finally(finish)

      return
    }

    await runFinal(scope, next, captured, controller, signal, config, source).finally(finish)
  }

  const runLive = async (
    scope: Scope,
    next: LiveCandidate,
    captured: Captured,
    controller: AbortController,
    signal: AbortSignal,
    config: CharacterProviderConfig,
    source: NarrationSource,
  ) => {
    await Promise.resolve()
      .then(async () => {
        const pack = input.pack(config.pack)

        const prompt = assembleCharacterPrompt({
          prompts: pack.prompts,
          mode: "live",
          observations: [...next.earlier, next.observation],
          constraints: next.constraints,
          expressions: Object.keys(pack.manifest.expressions),
          fallbackExpression: pack.manifest.fallbackExpression,
        })

        if (PROMPT_REPAIRS.live !== 0) throw new Error("live narration must never repair")

        if (signal.aborted) return

        const generated = await generateCharacterText({
          endpoints: input.endpoints,
          server: input.server,
          prompt,
          model: { providerID: config.providerID, modelID: config.modelID },
          signal,
          timeoutMs: NARRATION_TIMEOUT_MS,
          requestId: captured.requestKey,
          meter: input.usage.meter("live"),
        })

        // Live output gets zero repair requests: one decode, then skip.
        const decoded = decodeDialogue({
          text: generated.text,
          expressions: Object.keys(pack.manifest.expressions),
          fallbackExpression: pack.manifest.fallbackExpression,
          requestId: generated.requestId,
        })

        // An obsolete or disposed continuation returns without touching state, logs, timers or publication.
        if (!valid(scope, captured)) return

        if (decoded.result === "invalid") {
          input.usage.invalidOutput("live")
          show(scope, { state: "skipped", reason: "invalid-output", ...identity(scope) })

          return
        }

        accepted(scope, decoded.dialogue, source, captured.requestKey)
      })
      .catch((error: Error) => {
        if (!valid(scope, captured)) return
        show(scope, { state: "skipped", reason: classify(error, "live"), ...identity(scope) })

        if (!(error instanceof CharacterGenerationError) && !(error instanceof CharacterPackError) && !disposed)
          input.log.write("warn", "kurisu live narration failed", {})
      })
  }

  const runFinal = async (
    scope: Scope,
    next: FinalCandidate,
    captured: Captured,
    controller: AbortController,
    signal: AbortSignal,
    config: CharacterProviderConfig,
    source: NarrationSource,
  ) => {
    const started = now()
    const deadline = started + FINAL_TIMEOUT_MS
    const remaining = () => Math.max(1, Math.round(deadline - now()))

    await Promise.resolve()
      .then(async () => {
        const pack = input.pack(config.pack)
        const expressions = Object.keys(pack.manifest.expressions)
        const fallbackExpression = pack.manifest.fallbackExpression

        const promptInput = {
          prompts: pack.prompts,
          mode: "final" as const,
          report: next.report,
          previousNarration: next.previous,
          expressions,
          fallbackExpression,
        }

        const generate = (prompt: string) =>
          generateCharacterText({
            endpoints: input.endpoints,
            server: input.server,
            prompt,
            model: { providerID: config.providerID, modelID: config.modelID },
            signal,
            timeoutMs: remaining(),
            requestId: captured.requestKey,
            meter: input.usage.meter("final"),
          })

        let generated = await generate(assembleCharacterPrompt(promptInput))

        let decoded = decodeDialogue({
          text: generated.text,
          expressions,
          fallbackExpression,
          requestId: generated.requestId,
        })

        // At most one structural repair, inside the same deadline and ownership. The malformed output is never echoed.
        if (decoded.result === "invalid") input.usage.invalidOutput("final")

        if (decoded.result === "invalid" && PROMPT_REPAIRS.final > 0 && valid(scope, captured) && now() < deadline) {
          generated = await generate(
            assembleCharacterPrompt({ ...promptInput, repair: repairInstruction(decoded.summary) }),
          )
          decoded = decodeDialogue({
            text: generated.text,
            expressions,
            fallbackExpression,
            requestId: generated.requestId,
          })

          if (decoded.result === "invalid") input.usage.invalidOutput("final")
        }

        if (!valid(scope, captured)) return

        if (decoded.result === "invalid") {
          scope.shown = undefined
          scope.shownReport = undefined
          show(scope, { state: "failed", reason: "invalid-output", ...identity(scope) })

          return
        }

        accepted(scope, decoded.dialogue, source, captured.requestKey)
      })
      .catch((error: Error) => {
        if (!valid(scope, captured)) return
        scope.shown = undefined
        scope.shownReport = undefined
        show(scope, { state: "skipped", reason: classify(error, "final"), ...identity(scope) })

        if (!(error instanceof CharacterGenerationError) && !(error instanceof CharacterPackError) && !disposed)
          input.log.write("warn", "kurisu final narration failed", {})
      })
  }

  const accepted = (scope: Scope, dialogue: Dialogue, source: NarrationSource, request: string) => {
    // Outcome categories only: never the prompt, the source body or the generated text.
    if (source.kind === "final")
      input.log.write("info", "kurisu final narration ready", {
        run: scope.run,
        submission: scope.submission,
        version: source.version,
      })
    else
      input.log.write("info", "kurisu live narration ready", {
        run: scope.run,
        submission: scope.submission,
      })

    show(scope, {
      state: "ready",
      ...identity(scope),
      source,
      request,
      dialogue,
    })
  }

  const resolveFinal = (scope: Scope, reportID: ReportId, version: number, requestKey: string) => {
    const reply = input.report({ run: scope.run, submission: scope.submission, version })

    if (reply.result === "available") {
      const report = reply.report

      if (report.id !== reportID || report.version !== version) {
        scope.waiting = undefined
        show(scope, { state: "skipped", reason: "source-unavailable", ...identity(scope) })

        return
      }

      scope.waiting = undefined
      const previousNarration = previous(scope)

      // Final supersedes Live for the same submission; facts remain visible throughout.
      invalidateLive(scope, "superseded")
      supersedeFinal(scope, "superseded")
      scope.pending = {
        kind: "final",
        report,
        requestKey,
        previous: previousNarration,
        validity: scope.finalValidity,
        automatic: true,
      }
      scope.at = now()
      schedule(scope)

      return
    }

    if (reply.result === "pending") {
      scope.waiting = { report: reportID, version }
      show(scope, { state: "skipped", reason: "source-pending", ...identity(scope) })

      return
    }

    scope.waiting = undefined
    show(scope, { state: "skipped", reason: "source-unavailable", ...identity(scope) })
  }

  const announceFinal = (scope: Scope, observation: ReportObservation) => {
    const status = observation.status

    if (status.state !== "ready" && status.state !== "incomplete") return

    if (observation.association.certainty !== "exact") return

    if (observation.association.run !== scope.run || observation.association.submission !== scope.submission) return

    const key = `${observation.report}/${observation.version}`

    // A pending exact source becomes readable on a later announcement; this retry does not spend another automatic slot.
    if (scope.waiting?.report === observation.report && scope.waiting.version === observation.version) {
      resolveFinal(scope, observation.report, observation.version, key)

      return
    }

    if (scope.finalSeen.has(key)) return

    if (scope.finalVersion !== undefined && observation.version < scope.finalVersion) return
    scope.finalVersion = Math.max(scope.finalVersion ?? 0, observation.version)
    // The exact source stays known while this task is in the background, so returning to it can enqueue one attempt.
    scope.report = { report: observation.report, version: observation.version, state: status.state }

    scope.finalSeen.add(key)

    if (scope.finalSeen.size > NARRATION_SEEN) {
      const oldest = scope.finalSeen.values().next().value

      if (oldest !== undefined) scope.finalSeen.delete(oldest)
    }

    if (!isTarget(scope)) return

    resolveFinal(scope, observation.report, observation.version, key)
  }

  /**
   * Enqueues one automatic final attempt for the newest exact report when returning to a task that finished in the
   * background. It never replays earlier text, retries an attempted version or starts a speech backlog.
   */
  const resumeFinal = (scope: Scope) => {
    const announced = scope.report

    if (!announced) return

    const current = scope.narration

    if (
      current.state === "ready" &&
      current.source?.kind === "final" &&
      current.source.report === announced.report &&
      current.source.version === announced.version
    )
      return

    if (scope.finalAttempted !== undefined && scope.finalAttempted >= announced.version) return

    if (scope.pending?.kind === "final" || scope.inflight?.captured.kind === "final") return

    resolveFinal(scope, announced.report, announced.version, `${announced.report}/${announced.version}`)
  }

  const scopeOf = (snapshot: ExecutionSnapshot): Scope => {
    const submission = snapshot.submission

    if (!submission) throw new Error("scopeOf requires a submission")

    const existing = find(snapshot.run, submission.id)

    if (existing) return existing

    const scope: Scope = {
      run: snapshot.run,
      submission: submission.id,
      nativeSession: snapshot.native.session ?? "",
      revision: input.config().revision,
      pack: input.config().pack,
      execution: phaseOf(snapshot.execution.state),
      connected: snapshot.connection.state === "connected",
      ready: snapshot.observation.readiness === "ready",
      origin: snapshot.observation.origin,
      reconciliation: snapshot.observation.reconciliation.state,
      interruption: snapshot.interruption !== undefined,
      pendingInteraction: snapshot.interactions.some((item) => item.status.state === "pending"),
      incomplete: snapshot.gaps.length > 0,
      validity: 0,
      finalValidity: 0,
      calls: 0,
      lastStart: 0,
      automaticVersions: 0,
      seen: new Set(),
      finalSeen: new Set(),
      requests: new Set(),
      preserving: false,
      narration: idle(snapshot.run, submission.id),
      at: now(),
    }

    scopes.set(keyOf(scope.run, scope.submission), scope)
    trim()

    return scope
  }

  return {
    track(snapshot) {
      if (disposed || input.signal.aborted) return
      const submission = snapshot.submission

      if (!submission) {
        for (const scope of [...scopes.values()]) {
          if (scope.run !== snapshot.run) continue
          supersede(scope, "terminal")
          scopes.delete(keyOf(scope.run, scope.submission))
        }

        if (target?.mode === "agent" && target.run === snapshot.run) publishIdle(snapshot.run)

        return
      }

      const previousScope = [...scopes.values()].find(
        (scope) => scope.run === snapshot.run && scope.submission !== submission.id,
      )

      if (previousScope) {
        supersede(previousScope, "superseded")
        scopes.delete(keyOf(previousScope.run, previousScope.submission))
      }

      const scope = scopeOf(snapshot)
      const wasPendingInteraction = scope.pendingInteraction
      const wasConnected = scope.connected
      const wasExecution = scope.execution
      const wasReady = scope.ready
      const wasOrigin = scope.origin

      scope.nativeSession = snapshot.native.session ?? scope.nativeSession
      scope.execution = phaseOf(snapshot.execution.state)
      scope.connected = snapshot.connection.state === "connected"
      scope.ready = snapshot.observation.readiness === "ready"
      scope.origin = snapshot.observation.origin
      scope.reconciliation = snapshot.observation.reconciliation.state
      scope.pendingInteraction = snapshot.interactions.some((item) => item.status.state === "pending")
      scope.incomplete = snapshot.gaps.length > 0
      scope.interruption = snapshot.interruption !== undefined
      scope.revision = input.config().revision
      scope.pack = input.config().pack
      scope.at = now()

      const disconnected = !scope.connected && wasConnected
      const suspended = (scope.execution === "unknown" || scope.execution === "suspended") && wasExecution === "running"
      const lostReady = !scope.ready && wasReady
      const lostManaged = scope.origin !== "managed" && wasOrigin === "managed"
      const failedReconciliation = scope.reconciliation === "failed"

      if (scope.pendingInteraction && !wasPendingInteraction) invalidateLive(scope, "interaction-pending")
      else if (disconnected) invalidateLive(scope, "disconnected")
      else if (suspended) invalidateLive(scope, "disconnected")
      else if (scope.execution === "ended") invalidateLive(scope, "terminal")
      else if (scope.interruption) invalidateLive(scope, "terminal")
      else if (lostReady || failedReconciliation) invalidateLive(scope, "not-ready")
      else if (lostManaged) invalidateLive(scope, "superseded")

      // Resumed execution supersedes a final explanation of the earlier report; the new report will speak for itself.
      if (wasExecution === "ended" && (scope.execution === "running" || scope.execution === "suspended"))
        supersedeFinal(scope, "superseded")

      // A pending exact source becomes readable from the run's own report status; no polling or "latest" substitute.
      const announced = snapshot.report

      if (
        (announced.state === "ready" || announced.state === "incomplete") &&
        announced.report !== undefined &&
        announced.version !== undefined &&
        (scope.finalVersion === undefined || announced.version >= scope.finalVersion)
      ) {
        scope.finalVersion = announced.version
        scope.report = { report: announced.report, version: announced.version, state: announced.state }
      }

      if (
        scope.waiting &&
        announced.report === scope.waiting.report &&
        announced.version === scope.waiting.version &&
        (announced.state === "ready" || announced.state === "incomplete")
      )
        resolveFinal(scope, announced.report, announced.version, `${announced.report}/${announced.version}`)

      if (isTarget(scope)) {
        resumeFinal(scope)

        if (scope.pending) schedule(scope)
      }
    },

    observe(observation) {
      if (disposed || input.signal.aborted) return

      if (observation.delivery !== "live") return

      const run = observation.association.run
      const submission = observation.association.submission

      // Material events are scoped to their own exact association; there is no fallback to whichever task arrived last.
      if (!run || !submission || observation.association.certainty !== "exact") return
      const scope = find(run, submission)

      if (!scope) return

      if (observation.kind === "commentary") {
        if (observation.origin !== "kurisu") return

        try {
          candidate(scope, observation)
        } catch {
          if (!disposed) input.log.write("warn", "kurisu live narration candidate failed", {})
        }

        return
      }

      if (observation.kind === "report") {
        if (observation.origin !== "kurisu") return
        announceFinal(scope, observation)

        return
      }

      if (observation.origin !== "kurisu") return

      if (observation.kind === "tool" && observation.phase === "failed") {
        scope.failure = observation.error?.type ?? observation.name
        invalidateLive(scope, "superseded")

        return
      }

      if (observation.kind === "interaction" && observation.status.state === "pending") {
        scope.pendingInteraction = true
        invalidateLive(scope, "interaction-pending")

        return
      }

      if (observation.kind === "execution") {
        if (observation.change === "ended") invalidateLive(scope, "terminal")
        else if (observation.change === "suspended" || observation.change === "unknown")
          invalidateLive(scope, "disconnected")

        return
      }

      if (observation.kind === "connection" && observation.change !== "connected")
        invalidateLive(scope, "disconnected")
    },

    get(query) {
      const run = query?.run ?? (target?.mode === "agent" ? target.run : undefined)
      const submission = query?.submission ?? (target?.mode === "agent" ? target.submission : undefined)

      if (run && submission) {
        const scope = find(run, submission)

        return scope ? scope.narration : idle(run, submission)
      }

      return idle()
    },

    target(next) {
      const sameTarget =
        target !== undefined &&
        next !== undefined &&
        target.mode === next.mode &&
        target.run === next.run &&
        target.submission === next.submission

      if (sameTarget) {
        target = next

        return
      }

      target = next
      targetEpoch += 1

      // Leaving a target stops its optional work and drops queued narration; its facts and budget stay bounded.
      for (const scope of scopes.values()) {
        if (isTarget(scope)) continue
        const cut = scope.inflight?.captured.kind === "final" ? scope.shownReport : undefined
        const refund = cut !== undefined && scope.inflight?.automatic === true
        stopInflight(scope)
        clearTimer(scope)
        scope.pending = undefined
        scope.preserving = false

        // An attempt cut short by leaving produced no text: returning may try that version once more, and hiding the
        // window mid-explanation does not spend the automatic budget.
        if (cut && scope.finalAttempted === cut.version) scope.finalAttempted = cut.version - 1

        if (refund) scope.automaticVersions = Math.max(0, scope.automaticVersions - 1)

        // Work stopped here can never settle this scope's read model, so it must not stay "pending" for a return.
        if (scope.narration.state === "pending") {
          scope.shown = undefined
          scope.shownReport = undefined
          scope.narration = idle(scope.run, scope.submission)
        }
      }

      if (!next || next.mode !== "agent" || !next.run || !next.submission) {
        publishIdle()

        return
      }

      const scope = find(next.run, next.submission)

      if (scope) {
        revision += 1
        scope.narration = {
          ...scope.narration,
          revision,
          at: now(),
          generation: next.generation,
          configRevision: scope.revision,
        }
        input.publish(scope.narration)

        // A task that finished while another target was presented still owes its exact report one final attempt.
        resumeFinal(scope)

        if (scope.pending) schedule(scope)

        return
      }

      publishIdle(next.run, next.submission)
    },

    configurationChanged() {
      for (const scope of scopes.values()) supersede(scope, "configuration-changed")
    },

    yieldToChat() {
      for (const scope of scopes.values()) supersede(scope, "contended")
    },

    request(request) {
      if (disposed || input.signal.aborted) return { rejected: "not-ready" }
      const scope = find(request.run, request.submission)

      if (!scope || !isTarget(scope)) return { rejected: "not-ready" }

      if (
        scope.narration.state === "ready" &&
        scope.narration.source?.kind === "final" &&
        scope.narration.source.report === request.report &&
        scope.narration.source.version === request.version
      )
        return "ready"

      if (scope.requests.has(request.requestKey)) return "pending"

      if (scope.inflight?.captured.kind === "final" && scope.inflight.captured.requestKey === request.requestKey)
        return "pending"

      if (scope.pending?.kind === "final" && scope.pending.requestKey === request.requestKey) return "pending"

      const reply = input.report({ run: request.run, submission: request.submission, version: request.version })

      if (reply.result !== "available")
        return { rejected: reply.result === "pending" ? "source-pending" : "source-unavailable" }

      if (reply.report.id !== request.report || reply.report.version !== request.version)
        return { rejected: "source-unavailable" }

      scope.requests.add(request.requestKey)

      if (scope.requests.size > NARRATION_REQUESTS) {
        const oldest = scope.requests.values().next().value

        if (oldest !== undefined) scope.requests.delete(oldest)
      }

      supersedeFinal(scope, "superseded")
      scope.pending = {
        kind: "final",
        report: reply.report,
        requestKey: request.requestKey,
        previous: previous(scope),
        validity: scope.finalValidity,
        automatic: false,
      }
      schedule(scope)

      return "started"
    },

    running() {
      return [...scopes.values()].some((scope) => scope.inflight !== undefined)
    },

    settingsChanged() {
      const settings = input.settings()

      for (const scope of scopes.values()) {
        if (!settings.liveNarration) invalidateLive(scope, "disabled")

        if (!settings.finalNarration && (scope.pending?.kind === "final" || scope.inflight?.captured.kind === "final"))
          supersedeFinal(scope, "disabled")
      }
    },

    dispose() {
      disposed = true

      for (const scope of scopes.values()) {
        clearTimer(scope)
        scope.inflight?.controller.abort()
        scope.inflight = undefined
        scope.pending = undefined
        scope.validity += 1
        scope.finalValidity += 1
      }

      scopes.clear()
    },
  }
}

/** The narrator's phase for a native execution state. Only `running` is narratable live. */
function phaseOf(state: ExecutionSnapshot["execution"]["state"]): Scope["execution"] {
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

/** Maps a transport, pack or validator failure to a bounded reason with the mode's own vocabulary. */
function classify(error: Error, mode: "live" | "final"): NarrationReason {
  if (error instanceof CharacterPackError) {
    if (error.kind === "too-large") return "budget"

    return error.kind === "invalid" ? "prompt-unavailable" : "provider-unavailable"
  }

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
        return mode === "final" ? "invalid-output" : "not-ready"
      case "limit-reached":
        return "limit-reached"
    }
  }

  return "provider-unavailable"
}
