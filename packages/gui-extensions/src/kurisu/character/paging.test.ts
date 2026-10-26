import { expect, test } from "bun:test"
import type { CharacterMessage } from "../contract"
import { pageWindow } from "./paging"

const message = (id: string, status: CharacterMessage["status"] = "complete"): CharacterMessage => ({
  id,
  role: "user",
  createdAt: Number(id),
  status,
  text: `message ${id}`,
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

  // While detached, a periodic newest refresh cannot jump the reader or corrupt the order.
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

  // Returning to latest replaces the window and releases the detached state.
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
