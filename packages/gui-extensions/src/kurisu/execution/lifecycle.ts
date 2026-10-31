import { DateTime } from "effect"
import { SessionMessage } from "@opencode/schema/session-message"
import {
  ExecutionLimits,
  type EndReason,
  type Execution,
  type NativeError,
  type Preparation,
} from "../contract"
import type { NativeMessage } from "../native"
import type { SubmissionRecord } from "./references"

export type BlockReason = Extract<Preparation, { state: "blocked" }>["reason"]

export const blockStrength: readonly BlockReason[] = [
  "external-activity",
  "creation-rejected",
  "divergent-configuration",
  "identity-changed",
  "missing-session",
]

export function rankBlock(reason: BlockReason): number {
  return blockStrength.indexOf(reason)
}

export const activityOrigins = {
  kurisu: "managed",
  unknown: "uncertain",
  external: "external",
} as const

export const permissionReplies = {
  once: "allowed-once",
  always: "allowed-always",
  reject: "denied",
} as const

export function isActivity(message: NativeMessage): boolean {
  return ["user", "assistant", "synthetic", "shell", "compaction", "skill", "system", "idle"].includes(message.type)
}

export const isActivityMessage = isActivity

const bounded = (text: string, max: number, fallback: string) => text.slice(0, max) || fallback

const millis = (time: DateTime.Utc) => DateTime.toEpochMillis(time)

export function nativeError(error: { readonly type: string; readonly message: string }): NativeError {
  return {
    type: bounded(error.type, ExecutionLimits.label, "error"),
    message: error.message.slice(0, ExecutionLimits.excerpt),
  }
}

export const parseNativeError = nativeError

export function idleEnd(message: Extract<NativeMessage, { type: "idle" }>): EndReason {
  if (message.outcome === "succeeded") return { kind: "completed" }

  if (message.outcome === "failed")
    return { kind: "error", error: message.error ? nativeError(message.error) : { type: "error", message: "" } }

  return { kind: "interrupted", by: "unknown" }
}

export const idleEndReason = idleEnd

export function terminal(event: { readonly type: string; readonly data: object }): EndReason | undefined {
  if (event.type === "session.execution.succeeded") return { kind: "completed" }

  if (event.type === "session.execution.failed" && "error" in event.data)
    return { kind: "error", error: nativeError(event.data.error as { type: string; message: string }) }

  if (
    event.type === "session.execution.interrupted" &&
    "reason" in event.data &&
    event.data.reason !== "shutdown"
  )
    return { kind: "interrupted", by: event.data.reason as string }

  return undefined
}

export const terminalEventEnd = terminal

export function continuation(execution: Execution): "continuing" | "suspended" | "ended" | "unknown" {
  if (execution.state === "running" || execution.state === "starting") return "continuing"

  if (execution.state === "suspended") return "suspended"

  if (execution.state === "ended") return "ended"

  return "unknown"
}

export const executionContinuation = continuation

export function lastOf(execution: Execution): { readonly lastObserved: string; readonly lastObservedAt: number } {
  if (execution.state === "unknown")
    return {
      lastObserved: execution.lastObserved,
      lastObservedAt: execution.lastObservedAt,
    }

  return { lastObserved: execution.state, lastObservedAt: execution.lastObservedAt }
}

export const executionLastObserved = lastOf

export interface LifecycleRunState {
  readonly execution: Execution
  readonly record: { readonly submissions: readonly SubmissionRecord[] }
}

export function derive(
  facts: { readonly active: boolean; readonly messages: readonly NativeMessage[] },
  state: LifecycleRunState,
  now: number,
): Execution {
  const previous = state.execution

  if (facts.active)
    return { state: "running", since: previous.state === "running" ? previous.since : now, lastObservedAt: now }

  const newest = facts.messages.find(isActivity)

  if (!newest) return { state: "not-started", lastObservedAt: now }

  if (newest.type === "idle") {
    const observed = state.record.submissions.find(
      (item) => item.end?.ref && SessionMessage.ID.fromEvent(item.end.ref.event) === newest.id,
    )?.end

    return {
      state: "ended",
      at: millis(newest.time.created),
      lastObservedAt: now,
      end: observed?.end ?? idleEnd(newest),
      ref: observed?.ref,
    }
  }

  if (previous.state === "suspended") return { ...previous, lastObservedAt: now }

  return { state: "unknown", since: now, reason: "not-inspectable", ...lastOf(previous) }
}

export const deriveExecution = derive

export function lifecycleOf(
  facts: {
    readonly active: boolean
    readonly messages: readonly NativeMessage[]
    readonly inbox: readonly SessionMessage.ID[]
  },
  state: LifecycleRunState,
  current: SubmissionRecord | undefined,
  now: number,
): Execution {
  const derived = derive(facts, state, now)

  if (!current || current.delivery.state === "cancelled") return derived
  const idle = derived.state === "ended" || derived.state === "not-started"

  if (current.delivery.state === "delivered" || !idle) return derived

  if (current.admission.state === "uncertain" && !facts.inbox.includes(current.prompt))
    return { state: "unknown", since: now, reason: "uncertain-submission", ...lastOf(state.execution) }

  return { state: "starting", since: now, lastObservedAt: now }
}
