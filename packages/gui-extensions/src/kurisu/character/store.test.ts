import { describe, expect, test } from "bun:test"
import type { Persisted } from "../../sdk/core"
import type { Log } from "../../sdk/main"
import type { CharacterStore, SubmissionKey } from "../contract"
import {
  CHARACTER_REPLY_RESERVATION_BYTES,
  CHARACTER_STORE_BYTES,
  conversationPage,
  createCharacterStore,
  encodedBytes,
  findRequest,
  promptHistory,
  reservedBytes,
  summarize,
  withinCharacterBounds,
} from "./store"

const log: Log = { write: () => undefined }

const submissionKey = (value: string): SubmissionKey => {
  // SAFETY: SubmissionKey is a branded string, and the test supplies the literal it wants to use.
  return value as SubmissionKey
}

/** An envelope read from disk: a current store, a B1 store, or JSON the store must leave untouched. */
type StoredFixture =
  | CharacterStore
  | { readonly conversations: unknown; readonly activeConversationId?: string; readonly version?: unknown }

const persisted = (initial: StoredFixture) => {
  let value: StoredFixture = initial
  const writes: CharacterStore[] = []

  const store = {
    get value() {
      return value
    },
    ready: () => true,
    update: () => undefined,
    set: (next: CharacterStore) => {
      value = next
      writes.push(next)
    },
  } satisfies Persisted<CharacterStore, StoredFixture>

  return { store, writes, value: () => value }
}

const legacy = {
  conversations: [
    {
      id: "ccv_1",
      title: "Old",
      updatedAt: 1,
      messages: [
        { id: "ccm_1", role: "user", text: "hello", createdAt: 1, status: "complete" },
        { id: "ccm_2", role: "character", text: "hi", createdAt: 2, status: "complete" },
      ],
    },
  ],
  activeConversationId: "ccv_1",
}

describe("character conversation store", () => {
  test("migrates B1 plain text as historical messages and writes the versioned envelope once", () => {
    const host = persisted(legacy)
    const store = createCharacterStore(host.store, log)

    const loaded = store.load()

    expect(loaded).toMatchObject({
      version: 2,
      activeConversationId: "ccv_1",
      conversations: [
        {
          id: "ccv_1",
          messages: [
            { role: "user", text: "hello", legacy: true },
            { role: "character", text: "hi", legacy: true, status: "complete" },
          ],
        },
      ],
    })

    store.migrate()

    expect(host.writes).toHaveLength(1)
    expect(host.writes[0]).toMatchObject({ version: 2 })
    store.migrate()
    expect(host.writes).toHaveLength(1)
  })

  test("preserves an unreadable envelope instead of replacing it", () => {
    const unreadable = { version: 99, conversations: "keep me" }
    const host = persisted(unreadable)
    const store = createCharacterStore(host.store, log)

    expect(store.load()).toBeUndefined()
    store.migrate()
    store.recover()

    expect(host.writes).toEqual([])
    expect(host.value()).toEqual(unreadable)
  })

  test("an unsupported version never migrates an otherwise valid legacy shape", () => {
    const unsupported = { ...legacy, version: 99 }
    const host = persisted(unsupported)
    const store = createCharacterStore(host.store, log)

    expect(store.load()).toBeUndefined()
    store.migrate()
    store.recover()

    expect(host.writes).toEqual([])
    expect(host.value()).toEqual(unsupported)
  })

  test("a malformed current envelope is preserved rather than decoded as legacy", () => {
    const malformed = { ...legacy, version: 2, conversations: [{ id: "ccv_1", messages: "not a list" }] }
    const host = persisted(malformed)
    const store = createCharacterStore(host.store, log)

    expect(store.load()).toBeUndefined()
    store.migrate()

    expect(host.writes).toEqual([])
    expect(host.value()).toEqual(malformed)
  })

  test("settles a pending request from a previous process as interrupted", () => {
    const pending: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          messages: [
            {
              id: "ccm_1",
              role: "user",
              createdAt: 1,
              status: "complete",
              text: "hello",
              requestId: "ccr_1",
              requestKey: submissionKey("key-1"),
            },
            { id: "ccm_2", role: "character", createdAt: 1, status: "pending", requestId: "ccr_1" },
          ],
          updatedAt: 1,
        },
      ],
    }

    const host = persisted(pending)
    createCharacterStore(host.store, log).recover()

    expect(host.value()).toMatchObject({
      conversations: [{ messages: [{}, { status: "interrupted", reason: "interrupted" }] }],
    })
  })

  test("recover(live) leaves an owned request pending and settles an ownerless one", () => {
    const pending: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          messages: [
            { id: "ccm_1", role: "character", createdAt: 1, status: "pending", requestId: "ccr_live" },
            { id: "ccm_2", role: "character", createdAt: 2, status: "pending", requestId: "ccr_stale" },
          ],
          updatedAt: 1,
        },
      ],
    }

    const host = persisted(pending)
    createCharacterStore(host.store, log).recover(new Set(["ccr_live"]))

    expect(host.value()).toMatchObject({
      conversations: [
        { messages: [{ status: "pending" }, { status: "interrupted", reason: "interrupted" }] },
      ],
    })
  })

  test("finds one request across conversations and exposes the outcome pairing", () => {
    const state: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          updatedAt: 1,
          messages: [
            {
              id: "ccm_1",
              role: "user",
              createdAt: 1,
              status: "complete",
              text: "hello",
              requestKey: submissionKey("key-1"),
              requestId: "ccr_1",
            },
            { id: "ccm_2", role: "character", createdAt: 1, status: "cancelled", reason: "cancelled", requestId: "ccr_1" },
          ],
        },
      ],
    }

    expect(findRequest(state, submissionKey("key-1"))).toMatchObject({
      conversation: { id: "ccv_1" },
      user: { text: "hello" },
      character: { status: "cancelled" },
    })
    expect(findRequest(state, submissionKey("missing"))).toBeUndefined()
  })

  test("pages oldest first and continues before the oldest returned message", () => {
    const conversation = {
      id: "ccv_1",
      updatedAt: 1,
      messages: Array.from({ length: 10 }, (_, index) => ({
        id: `ccm_${index}`,
        role: "user" as const,
        createdAt: index,
        status: "complete" as const,
        text: `m${index}`,
      })),
    }

    const first = conversationPage(conversation, undefined, 4)

    expect(first).toMatchObject({
      messages: [{ id: "ccm_6" }, { id: "ccm_7" }, { id: "ccm_8" }, { id: "ccm_9" }],
      next: "ccm_6",
      complete: false,
    })

    expect(conversationPage(conversation, "ccm_6", 4)).toMatchObject({
      messages: [{ id: "ccm_2" }, { id: "ccm_3" }, { id: "ccm_4" }, { id: "ccm_5" }],
      next: "ccm_2",
      complete: false,
    })

    expect(conversationPage(conversation, "missing", 4)).toBeUndefined()
  })

  test("summary counts messages and pending work without bodies", () => {
    const state: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          title: "One",
          updatedAt: 2,
          messages: [
            { id: "a", role: "user", createdAt: 1, status: "complete", text: "secret" },
            { id: "b", role: "character", createdAt: 2, status: "pending", requestId: "ccr_1" },
          ],
        },
      ],
    }

    expect(summarize(state)).toEqual([
      { id: "ccv_1", title: "One", updatedAt: 2, messageCount: 2, pending: true },
    ])
  })

  test("enforces message and byte bounds", () => {
    const one: CharacterStore = { version: 2, conversations: [] }

    expect(withinCharacterBounds(one)).toBe(true)
    expect(
      withinCharacterBounds({
        version: 2,
        conversations: Array.from({ length: 65 }, (_, index) => ({
          id: `ccv_${index}`,
          updatedAt: 0,
          messages: [],
        })),
      }),
    ).toBe(false)
    expect(
      withinCharacterBounds({
        version: 2,
        conversations: [
          {
            id: "ccv_1",
            updatedAt: 0,
            messages: Array.from({ length: 257 }, (_, index) => ({
              id: `ccm_${index}`,
              role: "user" as const,
              createdAt: 0,
              status: "complete" as const,
              text: "x",
            })),
          },
        ],
      }),
    ).toBe(false)
    expect(
      withinCharacterBounds({
        version: 2,
        conversations: [
          {
            id: "ccv_1",
            updatedAt: 0,
            messages: [
              {
                id: "ccm_1",
                role: "user",
                createdAt: 0,
                status: "complete",
                text: "x".repeat(CHARACTER_STORE_BYTES),
              },
            ],
          },
        ],
      }),
    ).toBe(false)
  })

  test("reserves settlement space only for live pending requests", () => {
    const base: CharacterStore = {
      version: 2,
      conversations: [
        {
          id: "ccv_1",
          updatedAt: 0,
          messages: [{ id: "ccm_1", role: "character", createdAt: 0, status: "pending", requestId: "ccr_1" }],
        },
      ],
    }

    const empty = reservedBytes({ version: 2, conversations: [] })

    expect(reservedBytes(base)).toBe(encodedBytes(base) + CHARACTER_REPLY_RESERVATION_BYTES)
    expect(reservedBytes(base, new Set(["ccr_1"]))).toBe(encodedBytes(base) + CHARACTER_REPLY_RESERVATION_BYTES)
    expect(reservedBytes(base, new Set(["other"]))).toBe(encodedBytes(base))
    expect(reservedBytes({ version: 2, conversations: [] })).toBe(empty)
  })

  test("prompt history skips the current request, pending attempts and failed attempts", () => {
    const conversation = {
      id: "ccv_1",
      updatedAt: 1,
      messages: [
        { id: "a", role: "user" as const, createdAt: 1, status: "complete" as const, text: "first" },
        {
          id: "b",
          role: "character" as const,
          createdAt: 2,
          status: "complete" as const,
          segments: [{ id: "ccr_1_1", text: "reply", expression: "neutral" }],
          requestId: "ccr_1",
        },
        { id: "c", role: "character" as const, createdAt: 3, status: "failed" as const, reason: "timeout" as const, requestId: "ccr_2" },
        { id: "d", role: "character" as const, createdAt: 4, status: "pending" as const, requestId: "ccr_3" },
        { id: "e", role: "user" as const, createdAt: 5, status: "complete" as const, text: "current", requestId: "ccr_3" },
      ],
    }

    expect(promptHistory(conversation, "ccr_3")).toEqual([
      { role: "user", text: "first" },
      { role: "character", text: "reply" },
    ])
  })
})
