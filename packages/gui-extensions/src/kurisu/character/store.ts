import { Option, Schema } from "effect"
import { NonNegativeInt } from "@opencode/schema/schema"
import type { Persisted } from "../../sdk/core"
import type { Log } from "../../sdk/main"
import {
  CHARACTER_CONVERSATIONS,
  CHARACTER_MESSAGES,
  CHARACTER_PAGE,
  CharacterConversation,
  CharacterConversationSummary,
  CharacterStore,
  CharacterMessage,
  ExecutionLimits,
  type SubmissionKey,
} from "../contract"

/**
 * Upper bound on the serialized conversation store. Count limits alone do not bound the main-process write, so an
 * exchange is admitted only when the whole envelope after it still fits. Oversized history is rejected, never pruned.
 */
export const CHARACTER_STORE_BYTES = 524_288

/** One admission's durable identity: the user message that reserved it and the character message that settles it. */
export type CharacterRequestRecord = {
  readonly conversation: CharacterConversation
  readonly user: CharacterMessage
  readonly character?: CharacterMessage
}

const LegacyMessage = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  role: Schema.Literals(["user", "character"]),
  text: Schema.String.check(Schema.isMaxLength(ExecutionLimits.contextText)),
  expression: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  createdAt: NonNegativeInt,
  requestId: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(64))),
  status: Schema.Literals(["complete", "cancelled", "failed"]),
})

const LegacyConversation = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(ExecutionLimits.label))),
  messages: Schema.Array(LegacyMessage).check(Schema.isMaxLength(CHARACTER_MESSAGES)),
  updatedAt: NonNegativeInt,
})

const LegacyState = Schema.Struct({
  conversations: Schema.Array(LegacyConversation).check(Schema.isMaxLength(CHARACTER_CONVERSATIONS)),
  activeConversationId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
})

const emptyCharacterStore = (): CharacterStore => ({ version: 2, conversations: [] })

/**
 * Reads, migrates and writes the conversation envelope. `store.value` is raw JSON so an unreadable envelope is
 * preserved. A legacy B1 store migrates its plain text as historical messages; those are never replayed as validated
 * dialogue. A write replaces the envelope whole and reports whether storage accepted it.
 */
export function createCharacterStore(store: Persisted<unknown, unknown>, log: Log) {
  const load = (): CharacterStore | undefined => {
    if (store.value === null) return emptyCharacterStore()

    const current = Schema.decodeUnknownOption(CharacterStore)(store.value)

    if (Option.isSome(current)) return current.value

    const legacy = Schema.decodeUnknownOption(LegacyState)(store.value)

    if (Option.isNone(legacy)) return undefined

    return {
      version: 2,
      conversations: legacy.value.conversations.map((conversation) => ({
        ...conversation,
        messages: conversation.messages.map(migrateMessage),
      })),
      activeConversationId: legacy.value.activeConversationId,
    }
  }

  const save = (value: CharacterStore) => {
    try {
      store.set(JSON.parse(JSON.stringify(Schema.encodeSync(CharacterStore)(value))))

      return true
    } catch {
      log.write("error", "kurisu character conversation write failed", {
        conversations: value.conversations.length,
      })

      return false
    }
  }

  return {
    load,
    save,
    /** Writes the current version once; an unreadable envelope is left untouched. */
    migrate() {
      if (store.value === null) return

      if (Option.isSome(Schema.decodeUnknownOption(CharacterStore)(store.value))) return

      const migrated = load()

      if (!migrated) {
        log.write("warn", "kurisu character conversations unreadable", {})

        return
      }

      if (!save(migrated)) return

      log.write("info", "kurisu character conversations migrated", { conversations: migrated.conversations.length })
    },
    /**
     * Settles requests a previous process left pending. They are never auto-resumed: a pending character message
     * becomes an `interrupted` outcome, and the same request key now returns that outcome.
     */
    recover() {
      const current = load()

      if (!current) return

      const settled = {
        ...current,
        conversations: current.conversations.map((conversation) => ({
          ...conversation,
          messages: conversation.messages.map((message) =>
            message.role === "character" && message.status === "pending"
              ? { ...message, status: "interrupted" as const, reason: "interrupted" as const }
              : message,
          ),
        })),
      }

      if (JSON.stringify(settled) !== JSON.stringify(current)) save(settled)
    },
  }
}

function migrateMessage(message: typeof LegacyMessage.Type): CharacterMessage {
  if (message.role === "user")
    return {
      id: message.id,
      role: "user",
      createdAt: message.createdAt,
      status: "complete",
      text: message.text,
      requestId: message.requestId,
      legacy: true,
    }

  const settlementReason = { failed: "provider-error", cancelled: "cancelled" } as const

  return {
    id: message.id,
    role: "character",
    createdAt: message.createdAt,
    status: message.status,
    text: message.text,
    requestId: message.requestId,
    reason:
      message.status === "failed" || message.status === "cancelled"
        ? settlementReason[message.status]
        : undefined,
    legacy: true,
  }
}

/** Finds the one request that owns `key`, across every conversation, or nothing. */
export function findRequest(state: CharacterStore, key: SubmissionKey): CharacterRequestRecord | undefined {
  for (const conversation of state.conversations) {
    const user = conversation.messages.find((message) => message.role === "user" && message.requestKey === key)

    if (!user) continue

    return {
      conversation,
      user,
      character: user.requestId
        ? conversation.messages.find(
            (message) => message.role === "character" && message.requestId === user.requestId,
          )
        : undefined,
    }
  }

  return undefined
}

/** Compact summaries for the list method. Message bodies never travel here. */
export function summarize(state: CharacterStore): CharacterConversationSummary[] {
  return state.conversations.map((conversation) => {
    const summary = {
      id: conversation.id,
      updatedAt: conversation.updatedAt,
      messageCount: conversation.messages.length,
      pending: conversation.messages.some((message) => message.status === "pending"),
    }

    return conversation.title ? { ...summary, title: conversation.title } : summary
  })
}

/**
 * One page of a conversation, oldest first. `before` is exclusive; an unknown id yields undefined. `next` is the id to
 * pass as `before` for the preceding page.
 */
export function conversationPage(
  conversation: CharacterConversation,
  before?: string,
  limit = CHARACTER_PAGE,
): { messages: CharacterMessage[]; next?: string; complete: boolean } | undefined {
  const end = before
    ? conversation.messages.findIndex((message) => message.id === before)
    : conversation.messages.length

  if (end < 0) return undefined

  const start = Math.max(0, end - Math.min(limit, CHARACTER_MESSAGES))
  const next = start > 0 ? conversation.messages[start]?.id : undefined
  const page = { messages: conversation.messages.slice(start, end), complete: start === 0 }

  return next ? { ...page, next } : page
}

/** True when the envelope stays inside every count and byte bound. */
export function withinCharacterBounds(state: CharacterStore): boolean {
  if (state.conversations.length > CHARACTER_CONVERSATIONS) return false

  if (state.conversations.some((conversation) => conversation.messages.length > CHARACTER_MESSAGES)) return false

  return encodedBytes(state) <= CHARACTER_STORE_BYTES
}

export function encodedBytes(value: CharacterStore): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

/** Replaces the character message with `requestId`, leaving the rest of the conversation untouched. */
export function settleMessage(
  conversation: CharacterConversation,
  requestId: string,
  settle: (message: CharacterMessage) => CharacterMessage,
): CharacterConversation {
  return {
    ...conversation,
    messages: conversation.messages.map((message) =>
      message.role === "character" && message.requestId === requestId ? settle(message) : message,
    ),
    updatedAt: Date.now(),
  }
}

/** Prompt history: the durable messages before the new turn, without pending or failed attempts. */
export function promptHistory(
  conversation: CharacterConversation,
  requestId: string,
): Array<{ readonly role: "user" | "character"; readonly text: string }> {
  return conversation.messages.flatMap<{ readonly role: "user" | "character"; readonly text: string }>((message) => {
    if (message.requestId === requestId) return []

    if (message.role === "user") return message.text ? [{ role: "user" as const, text: message.text }] : []

    if (message.status !== "complete") return []

    if (message.segments)
      return [{ role: "character" as const, text: message.segments.map((segment) => segment.text).join("\n") }]

    return message.legacy && message.text ? [{ role: "character" as const, text: message.text }] : []
  })
}
