import { Option, Schema } from "effect"
import type { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import {
  ExecutionLimits,
  type EndReason,
  type Excerpt,
  type Execution,
  type Observation,
  type SubmissionId,
} from "../contract"
import { NativeMessages, call, decoded, type Call, type NativeConnection, type NativeMessage } from "../native"
import type { RunRecord } from "./references"

// Native history reads shared by attribution and reports. History order, not arrival time, says whose an assistant
// message is: it belongs to the user turn before it.

/** Messages read back at most to establish one boundary. */
const LIMIT = 2_048

/** Messages per page. */
const PAGE = 200

/** Whose user turn a message is in: a submission, external input, or not established. */
export type Owner = SubmissionId | "external" | undefined

/**
 * Reads backwards through native pages, newest first, until `through` and the user turn it belongs to are reached.
 * `complete` is false when the bound or the end of history came first.
 */
export async function readHistory(input: {
  readonly connection: NativeConnection
  readonly session: SessionID
  readonly signal: AbortSignal
  readonly through: SessionMessage.ID
}): Promise<Call<{ readonly messages: NativeMessage[]; readonly complete: boolean }>> {
  const page = async (
    messages: NativeMessage[],
    cursor?: string,
  ): Promise<Call<{ readonly messages: NativeMessage[]; readonly complete: boolean }>> => {
    const answer = decoded(
      await call(
        (signal) =>
          input.connection.client.message.list(
            {
              sessionID: input.session,
              limit: Math.min(PAGE, LIMIT - messages.length),
              ...(cursor ? { cursor } : { order: "desc" as const }),
            },
            { signal },
          ),
        input.signal,
      ),
      NativeMessages,
    )

    if (!answer.ok) return answer
    const all = [...messages, ...answer.value.data]
    const at = all.findIndex((message) => message.id === input.through)
    const turn = at < 0 ? -1 : all.findIndex((message, index) => index >= at && isTurn(message))

    if (turn >= 0) return { ok: true, value: { messages: all.slice(0, turn + 1), complete: true } }
    const next = answer.value.cursor.next ?? undefined

    if (!next || next === cursor || all.length >= LIMIT || input.signal.aborted)
      return { ok: true, value: { messages: all, complete: false } }

    return page(all, next)
  }

  return page([])
}

/** Each message's owner in `messages` (newest first, as read), by the user turn before it in history order. */
export function messageOwners(record: RunRecord, messages: readonly NativeMessage[]) {
  const prompts = new Map(
    record.submissions
      .filter((item) => item.attempted !== undefined && item.delivery.state !== "cancelled")
      .map((item) => [item.prompt, item.id]),
  )

  const owners = new Map<SessionMessage.ID, Owner>()

  messages.toReversed().reduce<Owner>((owner, message) => {
    const next = isTurn(message) ? (prompts.get(message.id) ?? "external") : owner
    owners.set(message.id, next)

    return next
  }, undefined)

  return owners
}

export function isTurn(message: NativeMessage) {
  return message.type === "user" || message.type === "shell"
}

export function isActivity(message: NativeMessage) {
  return ["user", "assistant", "synthetic", "shell", "compaction", "skill", "system", "idle"].includes(message.type)
}

export function bounded(text: string, max: number, fallback: string) {
  return text.slice(0, max) || fallback
}

export function excerpt(text: string, total = text.length, max: number = ExecutionLimits.excerpt): Excerpt {
  return total <= max && text.length === total
    ? { text, complete: true }
    : { text: text.slice(0, max), complete: false, total }
}

export function continuation(execution: Execution) {
  if (execution.state === "running" || execution.state === "starting") return "continuing" as const

  if (execution.state === "suspended") return "suspended" as const

  if (execution.state === "ended") return "ended" as const

  return "unknown" as const
}

export function lastOf(execution: Execution) {
  if (execution.state === "unknown")
    return {
      lastObserved: execution.lastObserved,
      lastObservedAt: execution.lastObservedAt,
    }

  return { lastObserved: execution.state, lastObservedAt: execution.lastObservedAt }
}

export function nativeError(error: { readonly type: string; readonly message: string }) {
  return {
    type: bounded(error.type, ExecutionLimits.label, "error"),
    message: error.message.slice(0, ExecutionLimits.excerpt),
  }
}

export function toolSummary(name: string, input: { readonly command?: unknown; readonly path?: unknown }) {
  if (name !== "shell" && !["read", "write", "edit", "glob", "grep"].includes(name)) return undefined

  const text = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.NonEmptyString)(name === "shell" ? input.command : input.path),
  )

  return text ? excerpt(text, text.length, ExecutionLimits.label) : undefined
}

export function contentText(content: ReadonlyArray<{ readonly type: string; readonly text?: string }>) {
  return content.flatMap((item) => (item.type === "text" && item.text ? [item.text] : [])).join("\n")
}

export function phaseOf(status: "streaming" | "running" | "completed" | "error") {
  if (status === "completed") return "succeeded" as const

  if (status === "error") return "failed" as const

  if (status === "running") return "progress" as const

  return "called" as const
}

export function shorten(observation: Observation, limit: number): Observation {
  if (!("content" in observation) || !observation.content || observation.content.text.length <= limit)
    return observation
  const content = observation.content

  return {
    ...observation,
    content: { text: content.text.slice(0, limit), complete: false, total: content.total ?? content.text.length },
  }
}

export function idleEnd(message: Extract<NativeMessage, { type: "idle" }>): EndReason {
  if (message.outcome === "succeeded") return { kind: "completed" }

  if (message.outcome === "failed")
    return { kind: "error", error: message.error ? nativeError(message.error) : { type: "error", message: "" } }

  return { kind: "interrupted", by: "unknown" }
}
