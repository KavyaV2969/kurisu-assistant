import type { CharacterMessage, CharacterRequestStatus, CharacterSegment } from "../contract"

/** How a fetched page joins the retained window. */
export type WindowMode = "replace" | "prepend" | "newest"

/** The bounded reading window and the cursor that owns its oldest retained message. */
export type Window = {
  /** Messages in canonical order, oldest first. */
  readonly messages: readonly CharacterMessage[]
  /** The id to pass as `before` for the preceding page. */
  readonly next: string | undefined
  /** The window no longer reaches the newest page; returning to it is explicit. */
  readonly detached: boolean
}

/**
 * Applies one page in its own direction. Older pages prepend, the newest page merges in canonical order, and each
 * direction evicts the opposite edge at the cache bound. The cursor belongs to the retained window: a newest refresh
 * never resets it to the newest page's cursor, and paging back never reorders history. Identical ids update in place;
 * no ordering is inferred from random ids or timestamps.
 */
export function pageWindow(input: {
  readonly current: readonly CharacterMessage[]
  readonly page: readonly CharacterMessage[]
  readonly mode: WindowMode
  readonly cursor: string | undefined
  readonly next: string | undefined
  readonly detached: boolean
  readonly cache: number
}): Window {
  if (input.mode === "replace") {
    const known = new Set<string>()

    return {
      messages: input.page
        .filter((message) => {
          if (known.has(message.id)) return false
          known.add(message.id)

          return true
        })
        .slice(-input.cache),
      next: input.cursor,
      detached: false,
    }
  }

  if (input.mode === "prepend") {
    const known = new Set(input.current.map((message) => message.id))
    const older: CharacterMessage[] = []

    for (const message of input.page) {
      if (known.has(message.id)) continue
      known.add(message.id)
      older.push(message)
    }

    const merged = [...older, ...input.current]

    if (merged.length > input.cache)
      return { messages: merged.slice(0, input.cache), next: input.cursor, detached: true }

    return { messages: merged, next: input.cursor, detached: input.detached }
  }

  // Reading earlier history: keep the position, the cursor and the detached flag until the user returns to latest.
  if (input.detached)
    return { messages: input.current, next: input.next, detached: true }

  const updates = new Map(input.page.map((message) => [message.id, message]))
  const merged = input.current.map((message) => updates.get(message.id) ?? message)
  const known = new Set(merged.map((message) => message.id))

  for (const message of input.page) {
    if (known.has(message.id)) continue
    merged.push(message)
    known.add(message.id)
  }

  if (merged.length > input.cache) {
    const trimmed = input.cache > 0 ? merged.slice(-input.cache) : []
    const oldest = trimmed[0]?.id ?? merged[merged.length - 1]?.id ?? input.next

    return { messages: trimmed, next: oldest, detached: false }
  }

  return { messages: merged, next: input.next, detached: false }
}

export function resolveSettledMessages(
  page: readonly CharacterMessage[],
  settled: ReadonlyMap<string, CharacterRequestStatus>,
  completed?: ReadonlyMap<string, readonly CharacterSegment[]>,
): readonly CharacterMessage[] {
  return page.map((message) => {
    if (message.role !== "character" || !message.requestId) return message

    if (message.status === "pending") {
      if (!settled.has(message.requestId)) return message

      const status = settled.get(message.requestId) ?? "interrupted"
      const done = status === "complete" ? completed?.get(message.requestId) : undefined

      return done ? { ...message, status, segments: done } : { ...message, status }
    }

    const done = completed?.get(message.requestId)

    return done ? { ...message, status: "complete" as const, segments: done } : message
  })
}
