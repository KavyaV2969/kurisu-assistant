import type {
  ExecutionSnapshot,
  NarrationReason,
  NarrationSource,
  Observation,
  ObservationStatus,
  RunId,
  SubmissionId,
} from "../contract"
import { CharacterPackError } from "./pack"
import type { PromptContext } from "./prompts"
import { CharacterGenerationError } from "./provider"

export type CommentaryObservation = Extract<Observation, { kind: "commentary" }>

export type NarrationExecutionPhase = "running" | "suspended" | "ended" | "unknown"

export type LiveEligibilityScope = {
  readonly run: RunId
  readonly submission: SubmissionId
  readonly nativeSession: string
  readonly execution: NarrationExecutionPhase
  readonly completed: boolean
  readonly connected: boolean
  readonly ready: boolean
  readonly origin: ObservationStatus["origin"]
  readonly pendingInteraction: boolean
}

/** Emits complete paragraphs once; an unfinished paragraph waits for more text or the block's ending. */
export function completedSections(observation: CommentaryObservation, offset: number) {
  const sections: CommentaryObservation[] = []
  let start = Math.max(0, offset - observation.range.start)

  for (const match of observation.content.text.matchAll(/\r?\n[\t ]*\r?\n/g)) {
    const end = match.index + match[0].length

    if (end <= start) continue
    const text = observation.content.text.slice(start, end).trim()

    if (text)
      sections.push({
        ...observation,
        phase: "final",
        range: { start: observation.range.start + start, end: observation.range.start + end },
        content: { text, complete: true },
      })

    start = end
  }

  if (observation.phase === "final" && start < observation.content.text.length) {
    const text = observation.content.text.slice(start).trim()

    if (text)
      sections.push({
        ...observation,
        range: { start: observation.range.start + start, end: observation.range.end },
        content: { text, complete: true },
      })

    start = observation.content.text.length
  }

  return { sections, offset: observation.range.start + start }
}

export function sameNarrationSource(left: NarrationSource | undefined, right: NarrationSource | undefined): boolean {
  if (left === undefined || right === undefined) return left === right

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

export function narrationConstraints(state: {
  readonly pendingInteraction: boolean
  readonly failure?: string
  readonly incomplete: boolean
}): PromptContext[] {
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

export function isLiveCommentaryEligible(scope: LiveEligibilityScope, observation: CommentaryObservation): boolean {
  return (
    observation.delivery === "live" &&
    observation.origin === "kurisu" &&
    observation.content.complete &&
    observation.content.text.trim().length > 0 &&
    observation.association.certainty === "exact" &&
    observation.association.run === scope.run &&
    observation.association.submission === scope.submission &&
    observation.source.session === scope.nativeSession &&
    (scope.execution === "running" || scope.completed) &&
    scope.connected &&
    scope.ready &&
    scope.origin === "managed" &&
    !scope.pendingInteraction
  )
}

export function narrationPhaseOf(state: ExecutionSnapshot["execution"]["state"]): NarrationExecutionPhase {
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

export function classifyNarrationFailure(error: Error, mode: "live" | "final"): NarrationReason {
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
