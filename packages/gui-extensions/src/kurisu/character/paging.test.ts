import { expect, test } from "bun:test"
import type { CharacterMessage } from "../contract"
import { pageWindow, resolveSettledMessages } from "./paging"

const message = (id: string, status: CharacterMessage["status"] = "complete"): CharacterMessage => ({
  id,
  role: "user",
  createdAt: Number(id),
  status,
  text: `message ${id}`,
})

const characterMessage = (
  id: string,
  requestId?: string,
  status: CharacterMessage["status"] = "pending",
  segments?: CharacterMessage["segments"],
): CharacterMessage => ({
  id,
  role: "character",
  createdAt: Number(id),
  status,
  text: `character ${id}`,
  requestId,
  segments,
})

const ids = (messages: readonly CharacterMessage[]) => messages.map((item) => item.id)

test("an earlier page prepends before the retained newer history", () => {
  const window = pageWindow({
    current: [message("3"), message("4")],
    page: [message("1"), message("2")],
    mode: "prepend",
    cursor: "1",
    next: "3",
    detached: false,
    cache: 96,
  })

  expect(ids(window.messages)).toEqual(["1", "2", "3", "4"])
  expect(window.next).toBe("1")
  expect(window.detached).toBe(false)
})

test("a newest refresh updates known ids in place and appends new ones in page order", () => {
  const window = pageWindow({
    current: [message("1"), message("2", "pending")],
    page: [message("2", "complete"), message("3")],
    mode: "newest",
    cursor: "2",
    next: "1",
    detached: false,
    cache: 96,
  })

  expect(ids(window.messages)).toEqual(["1", "2", "3"])
  expect(window.messages[1]?.status).toBe("complete")
  expect(window.next).toBe("1")
})

test("a newest page that does not overlap still appends after the retained window without reordering", () => {
  const window = pageWindow({
    current: [message("1"), message("2")],
    page: [message("5"), message("6")],
    mode: "newest",
    cursor: "5",
    next: "1",
    detached: false,
    cache: 96,
  })

  expect(ids(window.messages)).toEqual(["1", "2", "5", "6"])
  expect(window.next).toBe("1")
})

test("duplicate ids appear once and never duplicate a message", () => {
  const window = pageWindow({
    current: [message("1")],
    page: [message("2"), message("2"), message("1")],
    mode: "prepend",
    cursor: "2",
    next: "1",
    detached: false,
    cache: 96,
  })

  expect(ids(window.messages)).toEqual(["2", "1"])
})

test("paging back past the cache bound evicts the newest edge and keeps a usable latest path", () => {
  const window = pageWindow({
    current: [message("3"), message("4"), message("5"), message("6")],
    page: [message("1"), message("2")],
    mode: "prepend",
    cursor: "1",
    next: "3",
    detached: false,
    cache: 4,
  })

  expect(ids(window.messages)).toEqual(["1", "2", "3", "4"])
  expect(window.detached).toBe(true)
  expect(window.next).toBe("1")

  const refreshed = pageWindow({
    current: window.messages,
    page: [message("7"), message("8")],
    mode: "newest",
    cursor: "7",
    next: window.next,
    detached: window.detached,
    cache: 4,
  })

  expect(ids(refreshed.messages)).toEqual(["1", "2", "3", "4"])
  expect(refreshed.detached).toBe(true)

  const latest = pageWindow({
    current: refreshed.messages,
    page: [message("7"), message("8")],
    mode: "replace",
    cursor: "7",
    next: refreshed.next,
    detached: refreshed.detached,
    cache: 4,
  })

  expect(ids(latest.messages)).toEqual(["7", "8"])
  expect(latest.detached).toBe(false)
  expect(latest.next).toBe("7")
})

test("a newest refresh never resets the oldest cursor", () => {
  const window = pageWindow({
    current: [message("1")],
    page: [message("999")],
    mode: "newest",
    cursor: "999",
    next: "older",
    detached: false,
    cache: 96,
  })

  expect(window.next).toBe("older")
})

test("cache eviction at the newest edge advances the cursor with the retained window", () => {
  const window = pageWindow({
    current: [message("1"), message("2"), message("3")],
    page: [message("3"), message("4")],
    mode: "newest",
    cursor: "3",
    next: "0",
    detached: false,
    cache: 3,
  })

  expect(ids(window.messages)).toEqual(["2", "3", "4"])
  expect(window.next).toBe("2")
})

test("resolveSettledMessages leaves non-character messages and character messages without requestId unchanged", () => {
  const userMsg = message("1", "pending")
  const anonCharMsg = characterMessage("2", undefined, "pending")
  const settled = new Map([["req-1", "complete" as const]])

  const resolved = resolveSettledMessages([userMsg, anonCharMsg], settled)

  expect(resolved[0]).toEqual(userMsg)
  expect(resolved[1]).toEqual(anonCharMsg)
})

test("resolveSettledMessages leaves pending messages without settled records untouched", () => {
  const pendingMsg = characterMessage("1", "req-pending", "pending")
  const settled = new Map([["other-req", "complete" as const]])

  const resolved = resolveSettledMessages([pendingMsg], settled)

  expect(resolved[0]?.status).toBe("pending")
})

test("resolveSettledMessages updates pending messages with terminal outcome from settled map", () => {
  const msg1 = characterMessage("1", "req-1", "pending")
  const msg2 = characterMessage("2", "req-2", "pending")
  const settled = new Map([
    ["req-1", "failed" as const],
    ["req-2", "interrupted" as const],
  ])

  const resolved = resolveSettledMessages([msg1, msg2], settled)

  expect(resolved[0]?.status).toBe("failed")
  expect(resolved[1]?.status).toBe("interrupted")
})

test("resolveSettledMessages attaches completed dialogue segments when present", () => {
  const pendingMsg = characterMessage("1", "req-complete", "pending")
  const doneMsg = characterMessage("2", "req-done", "complete")
  const segments = [{ expression: "neutral", text: "Hello there" }]
  const settled = new Map([["req-complete", "complete" as const]])
  const completed = new Map([
    ["req-complete", segments],
    ["req-done", segments],
  ])

  const resolved = resolveSettledMessages([pendingMsg, doneMsg], settled, completed)

  expect(resolved[0]?.status).toBe("complete")
  expect(resolved[0]?.segments).toEqual(segments)
  expect(resolved[1]?.status).toBe("complete")
  expect(resolved[1]?.segments).toEqual(segments)
})

test("resolveSettledMessages works when completed map is omitted", () => {
  const pendingMsg = characterMessage("1", "req-1", "pending")
  const settled = new Map([["req-1", "complete" as const]])

  const resolved = resolveSettledMessages([pendingMsg], settled)

  expect(resolved[0]?.status).toBe("complete")
  expect(resolved[0]?.segments).toBeUndefined()
})

test("resolveSettledMessages handles empty inputs", () => {
  expect(resolveSettledMessages([], new Map())).toEqual([])
})
