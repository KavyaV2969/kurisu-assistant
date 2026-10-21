import { expect, test } from "bun:test"
import { createGenerationSlots } from "./scheduler"

test("a free slot is granted immediately; a full set grants in chat, final, live order", async () => {
  const slots = createGenerationSlots({ limit: 1 })
  const first = slots.tryReserve("chat")

  expect(first).toBeDefined()
  expect(slots.free()).toBe(0)

  const live = slots.reserve("live")
  const final = slots.reserve("final")
  const chat = slots.reserve("chat")

  first?.release()

  const grantedChat = await chat
  expect(grantedChat?.lane).toBe("chat")
  grantedChat?.release()

  const grantedFinal = await final
  expect(grantedFinal?.lane).toBe("final")
  grantedFinal?.release()

  const grantedLive = await live
  expect(grantedLive?.lane).toBe("live")
  grantedLive?.release()

  expect(slots.occupied()).toBe(0)
})

test("an aborted waiter is removed and resolves undefined without taking a slot", async () => {
  const slots = createGenerationSlots({ limit: 1 })
  const held = slots.tryReserve("live")
  const controller = new AbortController()
  const waiting = slots.reserve("chat", controller.signal)

  controller.abort()

  expect(await waiting).toBeUndefined()
  expect(slots.occupied()).toBe(1)

  held?.release()
  expect(slots.occupied()).toBe(0)
})

test("releasing a slot twice frees capacity once; a late finalizer cannot free another slot", () => {
  const slots = createGenerationSlots({ limit: 2 })
  const first = slots.tryReserve("final")
  const second = slots.tryReserve("live")

  first?.release()
  first?.release()

  expect(slots.occupied()).toBe(1)
  expect(slots.free()).toBe(1)

  second?.release()
  expect(slots.occupied()).toBe(0)
})

test("a positive limit is required", () => {
  expect(() => createGenerationSlots({ limit: 0 })).toThrow()
})
