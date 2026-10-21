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
import { DIALOGUE_EXPRESSION, DIALOGUE_SEGMENTS, DIALOGUE_TEXT } from "./dialogue"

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

// Presence of the version property is what selects the versioned path; its value is then read only by the current
// envelope schema. The unversioned B1 shape has no `version`.
const VersionedEnvelope = Schema.decodeUnknownOption(Schema.Struct({ version: Schema.Unknown }))

const CurrentEnvelope = Schema.decodeUnknownOption(Schema.Struct({ version: Schema.Literal(2) }))

const emptyCharacterStore = (): CharacterStore => ({ version: 2, conversations: [] })

/**
 * The encoded size a pending admission may grow by when it settles with a maximal validated reply. It over-reserves on
 * purpose: eight segments of `DIALOGUE_TEXT` UTF-16 code units can still cost six bytes each once JSON escapes a control
 * character, which is what the store writes.
 */
export const CHARACTER_REPLY_RESERVATION_BYTES = new TextEncoder().encode(
  JSON.stringify({
    id: "c".repeat(64),
    role: "character",
    createdAt: Number.MAX_SAFE_INTEGER,
    status: "complete",
    requestId: "c".repeat(64),
    reason: "storage-failure",
    segments: Array.from({ length: DIALOGUE_SEGMENTS }, () => ({
      id: "c".repeat(96),
      text: "\u0000".repeat(DIALOGUE_TEXT),
      expression: "e".repeat(DIALOGUE_EXPRESSION),
    })),
  }),
).byteLength

/** A pending character message whose request id is in `live` still owns a generation this process may settle. */
const reservedRequests = (state: CharacterStore, live: ReadonlySet<string> | undefined) =>
  state.conversations.flatMap((conversation) =>
    conversation.messages.flatMap((message) =>
      message.role === "character" &&
      message.status === "pending" &&
      message.requestId !== undefined &&
      (live === undefined || live.has(message.requestId))
        ? [message.requestId]
        : [],
    ),
  )

/**
 * Reads, migrates and writes the conversation envelope. `store.value` is raw JSON so an unreadable envelope is
 * preserved. A legacy B1 store migrates its plain text as historical messages; those are never replayed as validated
 * dialogue. A write replaces the envelope whole and reports whether storage accepted it.
 */
export function createCharacterStore(store: Persisted<unknown, unknown>, log: Log) {
  const load = (): CharacterStore | undefined => {
    if (store.value === null) return emptyCharacterStore()

    // The envelope's version decides the migration path. Unknown versions and malformed current envelopes are left
    // untouched: a newer or damaged store must never be decoded as the unversioned B1 shape, which would discard fields.
    const versioned = Option.isSome(VersionedEnvelope(store.value))

    if (versioned) {
      if (Option.isNone(CurrentEnvelope(store.value))) return undefined

      const current = Schema.decodeUnknownOption(CharacterStore)(store.value)

      return Option.isSome(current) ? current.value : undefined
    }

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
     * becomes an `interrupted` outcome, and the same request key now returns that outcome. With `live`, only requests
     * this process no longer owns are settled; listing history uses that to stop presenting an ownerless record as
     * normal in-flight work. Returns the readable state after recovery and whether a changed state could be written;
     * a write failure must stay visible to readers instead of presenting ownerless work as active.
     */
    recover(live?: ReadonlySet<string>) {
      const current = load()

      if (!current) return { changed: false, written: true, state: undefined }

      const settled = {
        ...current,
        conversations: current.conversations.map((conversation) => ({
          ...conversation,
          messages: conversation.messages.map((message) =>
            message.role === "character" &&
            message.status === "pending" &&
            (live === undefined || !live.has(message.requestId ?? ""))
              ? { ...message, status: "interrupted" as const, reason: "interrupted" as const }
              : message,
          ),
        })),
      }

      if (JSON.stringify(settled) === JSON.stringify(current))
        return { changed: false, written: true, state: current }

      return { changed: true, written: save(settled), state: settled }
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
  const page = { messages: attribute(conversation.messages, conversation.messages.slice(start, end)), complete: start === 0 }

  return next ? { ...page, next } : page
}

/**
 * Fills a character record's missing configuration from the user request that shares its id, so pages written by the
 * previous B3 build still name their originating pack and revision. Unrecoverable records stay unknown: the current
 * global configuration is never substituted.
 */
function attribute(all: readonly CharacterMessage[], messages: readonly CharacterMessage[]): CharacterMessage[] {
  return messages.map((message) => {
    if (message.config || !message.requestId) return message

    const source = all.find(
      (candidate) =>
        candidate.role === "user" && candidate.requestId === message.requestId && candidate.config !== undefined,
    )

    return source?.config ? { ...message, config: source.config } : message
  })
}

/**
 * True when the envelope stays inside every count and byte bound, including the space a pending admission may need to
 * settle. `live` names the requests this process still owns; omit it to reserve for every pending message.
 */
export function withinCharacterBounds(state: CharacterStore, live?: ReadonlySet<string>): boolean {
  if (state.conversations.length > CHARACTER_CONVERSATIONS) return false

  if (state.conversations.some((conversation) => conversation.messages.length > CHARACTER_MESSAGES)) return false

  return reservedBytes(state, live) <= CHARACTER_STORE_BYTES
}

/** Encoded bytes of the envelope plus one maximal settlement per reserved pending request. */
export function reservedBytes(state: CharacterStore, live?: ReadonlySet<string>): number {
  return encodedBytes(state) + reservedRequests(state, live).length * CHARACTER_REPLY_RESERVATION_BYTES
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
