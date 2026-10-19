import type { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import type { SubmissionId } from "../contract"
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

function isTurn(message: NativeMessage) {
  return message.type === "user" || message.type === "shell"
}
