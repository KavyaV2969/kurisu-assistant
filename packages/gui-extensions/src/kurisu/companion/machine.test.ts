import { describe, expect, test } from "bun:test"
import { defaults, isLate, type Thresholds } from "./config"
import { createEventBus, type CompanionEvent } from "./events"
import { createStateMachine, derive, deriveOverlays, initial, reduce } from "./machine"
import type { CharacterState } from "./states"

const t0 = 1_000_000

// Most cases end turns at the instant they start; without the least thinking time their results read directly. The
// hold itself is tested with the defaults ("least thinking time").
const instant: Thresholds = { ...defaults, minThinkingMs: 0 }

// Applies events at the given times and returns the derived state at `at`.
const run = (steps: readonly (readonly [number, CompanionEvent])[], at: number, config: Thresholds = instant) => {
  const facts = steps.reduce((current, [time, event]) => reduce(current, event, time, config), initial)

  return derive(facts, at, config)
}

describe("states from events", () => {
  test.each<[string, readonly CompanionEvent[], CharacterState]>([
    ["nothing happened", [], "idle"],
    ["generation started", [{ type: "GEN_START", id: "g" }], "thinking"],
    // Text arriving is not speech: only audio playback (SPEAKING_START) is.
    ["first output arrived", [{ type: "GEN_START", id: "g" }, { type: "FIRST_TOKEN", id: "g" }], "thinking"],
    ["a tool runs", [{ type: "TOOL_START", id: "t" }], "working"],
    ["mic is capturing", [{ type: "LISTENING_START" }], "listening"],
    ["speech plays", [{ type: "SPEAKING_START" }], "speaking"],
    ["a permission waits", [{ type: "PERMISSION_REQUESTED", id: "p" }], "needs_permission"],
    ["fullscreen app", [{ type: "FULLSCREEN_ON" }], "hidden"],
    ["do not disturb", [{ type: "DND_ON" }], "hidden"],
  ])("%s → %s", (_, events, expected) => {
    expect(run(events.map((event) => [t0, event] as const), t0)).toBe(expected)
  })
})

describe("priority", () => {
  // Each pair: the higher state wins over the lower one when both apply (SPEC.md §2 order).
  const raise: Readonly<Partial<Record<CharacterState, readonly CompanionEvent[]>>> = {
    hidden: [{ type: "DND_ON" }],
    needs_permission: [{ type: "PERMISSION_REQUESTED", id: "p" }],
    error: [{ type: "ERROR" }],
    listening: [{ type: "LISTENING_START" }],
    speaking: [{ type: "SPEAKING_START" }],
    working: [{ type: "TOOL_START", id: "t" }],
    thinking: [{ type: "GEN_START", id: "g2" }],
    finished: [{ type: "GEN_START", id: "g1" }, { type: "GEN_END", id: "g1", ok: true }],
  }

  const order: readonly CharacterState[] = ["hidden", "needs_permission", "error", "listening", "speaking", "working", "thinking", "finished"]
  const pairs = order.flatMap((high, index) => order.slice(index + 1).map((low) => [high, low] as const))

  test.each(pairs)("%s outranks %s", (high, low) => {
    const events = [...(raise[low] ?? []), ...(raise[high] ?? [])]

    expect(run(events.map((event) => [t0, event] as const), t0)).toBe(high)
  })

  test("attention outranks waking and the idle family, and loses to finished", () => {
    const away: CompanionEvent = { type: "PRESENCE", away: true }

    const steps = [
      [t0, away],
      [t0, { type: "GEN_START", id: "g" }],
      [t0, { type: "GEN_END", id: "g", ok: true }],
    ] as const

    expect(run(steps, t0)).toBe("finished")
    expect(run(steps, t0 + defaults.finishedMs + 1)).toBe("attention")
  })
})

describe("short states return on their own", () => {
  test.each<[CharacterState, CompanionEvent[], number]>([
    ["finished", [{ type: "GEN_START", id: "g" }, { type: "GEN_END", id: "g", ok: true }], defaults.finishedMs],
    ["error", [{ type: "ERROR" }], defaults.errorMs],
  ])("%s ends after its duration", (state, events, duration) => {
    const steps = events.map((event) => [t0, event] as const)

    expect(run(steps, t0 + duration - 1)).toBe(state)
    expect(run(steps, t0 + duration)).toBe("idle")
  })

  test("waking follows input while asleep, then returns to idle", () => {
    const steps = [
      [t0, { type: "IDLE_TICK", idleSeconds: defaults.sleepAfter, hour: 12 }],
      [t0 + 10, { type: "USER_INPUT" }],
    ] as const

    expect(run(steps.slice(0, 1), t0)).toBe("sleeping")
    expect(run(steps, t0 + 10)).toBe("waking")
    expect(run(steps, t0 + 10 + defaults.wakingMs)).toBe("idle")
  })

  test("a failed tool flashes error and the work continues afterwards", () => {
    const steps = [
      [t0, { type: "TOOL_START", id: "a" }],
      [t0, { type: "TOOL_START", id: "b" }],
      [t0 + 5, { type: "TOOL_END", id: "a", ok: false }],
    ] as const

    expect(run(steps, t0 + 5)).toBe("error")
    expect(run(steps, t0 + 5 + defaults.errorMs)).toBe("working")
  })
})

describe("thresholds", () => {
  test("working turns into long_task after T seconds of continuous tool work", () => {
    const steps = [[t0, { type: "TOOL_START", id: "t" }]] as const

    expect(run(steps, t0 + defaults.longTaskAfter * 1000 - 1)).toBe("working")
    expect(run(steps, t0 + defaults.longTaskAfter * 1000)).toBe("long_task")
  })

  test("idle → bored → sleeping by idle time; late at night bored becomes sleeping", () => {
    const tick = (idleSeconds: number, hour = 12) => run([[t0, { type: "IDLE_TICK", idleSeconds, hour }]], t0)

    expect(tick(defaults.boredAfter - 1)).toBe("idle")
    expect(tick(defaults.boredAfter)).toBe("bored")
    expect(tick(defaults.sleepAfter)).toBe("sleeping")
    expect(tick(defaults.boredAfter, 2)).toBe("sleeping")
  })

  test("the late-night window can wrap past midnight", () => {
    expect([22, 23, 0, 5, 6].map((hour) => isLate(hour, defaults))).toEqual([false, true, true, true, false])
    expect(isLate(14, { ...defaults, lateFrom: 13, lateUntil: 15 })).toBe(true)
  })
})

describe("attention and presence", () => {
  test("finishing while away raises attention until the user is back or notices", () => {
    const base = [
      [t0, { type: "PRESENCE", away: true }],
      [t0, { type: "GEN_START", id: "g" }],
      [t0, { type: "GEN_END", id: "g", ok: false }],
    ] as const

    const later = t0 + 10

    expect(run(base, later)).toBe("attention")
    expect(run([...base, [later, { type: "NOTICED" }]], later)).toBe("idle")
    expect(run([...base, [later, { type: "PRESENCE", away: false }]], later)).toBe("idle")
  })

  test("permissions resolve individually", () => {
    const steps = [
      [t0, { type: "PERMISSION_REQUESTED", id: "a" }],
      [t0, { type: "PERMISSION_REQUESTED", id: "b" }],
      [t0, { type: "PERMISSION_RESOLVED", id: "a" }],
    ] as const

    expect(run(steps, t0)).toBe("needs_permission")
    expect(run([...steps, [t0, { type: "PERMISSION_RESOLVED", id: "b" }]], t0)).toBe("idle")
  })
})

describe("the machine", () => {
  test("overlays layer on the base state and clear while hidden", () => {
    const machine = createStateMachine(defaults, t0)

    machine.dispatch({ type: "SYSTEM_STATS", cpu: 95, memory: 40, battery: { level: 10, charging: false } }, t0)
    machine.dispatch({ type: "IDLE_TICK", idleSeconds: 0, hour: 1 }, t0)
    expect(machine.view()).toMatchObject({ state: "idle", overlays: ["strained", "tired", "low_battery"] })

    machine.dispatch({ type: "FULLSCREEN_ON" }, t0)
    expect(machine.view()).toMatchObject({ state: "hidden", overlays: [] })
  })

  test("listeners hear only visible changes, and since tracks when the state began", () => {
    const machine = createStateMachine(instant, t0)
    const seen: string[] = []

    machine.subscribe((view) => seen.push(`${view.state}@${view.since}`))
    machine.dispatch({ type: "IDLE_TICK", idleSeconds: 1, hour: 12 }, t0 + 1)
    machine.dispatch({ type: "GEN_START", id: "g" }, t0 + 2)
    machine.dispatch({ type: "GEN_START", id: "g" }, t0 + 3)
    machine.dispatch({ type: "GEN_END", id: "g", ok: true }, t0 + 4)

    expect(seen).toEqual([`thinking@${t0 + 2}`, `finished@${t0 + 4}`])
    expect(machine.nextChange()).toBe(t0 + 4 + defaults.finishedMs)
    machine.tick(t0 + 4 + defaults.finishedMs)
    expect(seen.at(-1)).toBe(`idle@${t0 + 4 + defaults.finishedMs}`)
  })

  test("nextChange schedules the long-task switch", () => {
    const machine = createStateMachine(defaults, t0)

    machine.dispatch({ type: "TOOL_START", id: "t" }, t0)
    expect(machine.nextChange()).toBe(t0 + defaults.longTaskAfter * 1000)
    expect(machine.tick(t0 + defaults.longTaskAfter * 1000).state).toBe("long_task")
  })

  test("new thresholds apply at once", () => {
    const machine = createStateMachine(defaults, t0)

    machine.dispatch({ type: "IDLE_TICK", idleSeconds: 120, hour: 12 }, t0)
    expect(machine.view().state).toBe("idle")
    machine.configure({ ...defaults, boredAfter: 60 }, t0)
    expect(machine.view().state).toBe("bored")
  })
})

describe("event bus", () => {
  test("delivers in order, isolates a failing listener, and unsubscribes", () => {
    const errors: string[] = []
    const bus = createEventBus((error) => errors.push(error.message))
    const seen: string[] = []

    bus.subscribe(() => {
      throw new Error("boom")
    })
    const stop = bus.subscribe((event) => seen.push(event.type))

    bus.emit({ type: "USER_INPUT" })
    stop()
    bus.emit({ type: "ERROR" })

    expect(seen).toEqual(["USER_INPUT"])
    expect(errors).toEqual(["boom", "boom"])
  })
})

describe("least thinking time", () => {
  test("an instant reply still shows thinking, then finished for its full time", () => {
    const machine = createStateMachine(defaults, 0)

    machine.dispatch({ type: "GEN_START", id: "t" }, 1_000)
    machine.dispatch({ type: "FIRST_TOKEN", id: "t" }, 1_020)
    machine.dispatch({ type: "GEN_END", id: "t", ok: true }, 1_030)
    expect(machine.view().state).toBe("thinking")
    expect(machine.nextChange()).toBe(1_000 + defaults.minThinkingMs)
    expect(machine.tick(1_000 + defaults.minThinkingMs).state).toBe("finished")
    expect(machine.tick(1_000 + defaults.minThinkingMs + defaults.finishedMs - 1).state).toBe("finished")
    expect(machine.tick(1_000 + defaults.minThinkingMs + defaults.finishedMs).state).toBe("idle")
  })

  test("a slow turn is not held any longer than it runs", () => {
    const machine = createStateMachine(defaults, 0)

    machine.dispatch({ type: "GEN_START", id: "t" }, 1_000)
    machine.dispatch({ type: "GEN_END", id: "t", ok: true }, 5_000)
    expect(machine.view().state).toBe("finished")
  })

  test("an end for a turn that never started changes nothing, even while away", () => {
    const machine = createStateMachine(defaults, 0)

    machine.dispatch({ type: "PRESENCE", away: true }, 1)
    machine.dispatch({ type: "GEN_END", id: "never", ok: true }, 2)
    expect(machine.view().state).toBe("idle")
  })
})

describe("summoned surfaces", () => {
  test("during fullscreen the ambient state hides, but the revealed state still shows a waiting request", () => {
    const machine = createStateMachine(defaults, 0)
    const seen: string[] = []

    machine.subscribe((view) => seen.push(`${view.state}/${view.revealed.state}`))
    machine.dispatch({ type: "FULLSCREEN_ON" }, 1)
    machine.dispatch({ type: "PERMISSION_REQUESTED", id: "p" }, 2)
    expect(machine.view()).toMatchObject({ state: "hidden", revealed: { state: "needs_permission" } })
    // The request arriving behind fullscreen is still published, so a summoned companion updates.
    expect(seen).toEqual(["hidden/idle", "hidden/needs_permission"])
  })

  test("overlays are suppressed for ambient surfaces only", () => {
    const machine = createStateMachine(defaults, 0)

    machine.dispatch({ type: "RUN_PROBLEM", id: "r", problem: "disconnected" }, 1)
    machine.dispatch({ type: "DND_ON" }, 2)
    expect(machine.view()).toMatchObject({ overlays: [], revealed: { state: "idle", overlays: ["disconnected"] } })
  })
})


describe("FIT2107 structural coverage and boundary value analysis", () => {
  test("MC/DC for idle family state decision: facts.idleSeconds >= sleepAfter || (late && idleSeconds >= boredAfter)", () => {
    const config = { ...defaults, boredAfter: 60, sleepAfter: 300 }

    // Condition A: idleSeconds >= sleepAfter with late = false
    expect(derive({ ...initial, late: false, idleSeconds: 300 }, 0, config)).toBe("sleeping")
    expect(derive({ ...initial, late: false, idleSeconds: 299 }, 0, config)).toBe("bored")

    // Condition B: late toggle with idleSeconds = boredAfter (A is false, C is true)
    expect(derive({ ...initial, late: true, idleSeconds: 60 }, 0, config)).toBe("sleeping")
    expect(derive({ ...initial, late: false, idleSeconds: 60 }, 0, config)).toBe("bored")

    // Condition C: idleSeconds >= boredAfter toggle with late = true (A is false, B is true)
    expect(derive({ ...initial, late: true, idleSeconds: 60 }, 0, config)).toBe("sleeping")
    expect(derive({ ...initial, late: true, idleSeconds: 59 }, 0, config)).toBe("idle")
  })

  test("Boundary value analysis for long_task vs working transition", () => {
    const config = { ...defaults, longTaskAfter: 30 }
    const tStart = 100_000

    // Undefined workingSince stays working
    expect(derive({ ...initial, tools: ["tool-1"], workingSince: undefined }, tStart + 35_000, config)).toBe("working")

    // Boundary - 1 ms: (longTaskAfter * 1000 - 1) -> working
    expect(derive({ ...initial, tools: ["tool-1"], workingSince: tStart }, tStart + 29_999, config)).toBe("working")

    // Exact boundary: (longTaskAfter * 1000) -> long_task
    expect(derive({ ...initial, tools: ["tool-1"], workingSince: tStart }, tStart + 30_000, config)).toBe("long_task")

    // Boundary + 1 ms: (longTaskAfter * 1000 + 1) -> long_task
    expect(derive({ ...initial, tools: ["tool-1"], workingSince: tStart }, tStart + 30_001, config)).toBe("long_task")
  })

  test("MC/DC and BVA for thinking state decision: generations.length > 0 || (thinkingUntil ?? 0) > now", () => {
    const now = 50_000

    // Condition 1: generations.length > 0 with thinkingUntil undefined
    expect(derive({ ...initial, generations: [{ id: "g1", started: false }] }, now, defaults)).toBe("thinking")
    expect(derive({ ...initial, generations: [] }, now, defaults)).toBe("idle")

    // Condition 2: (thinkingUntil ?? 0) > now with empty generations
    expect(derive({ ...initial, thinkingUntil: now }, now, defaults)).toBe("idle")
    expect(derive({ ...initial, thinkingUntil: now + 1 }, now, defaults)).toBe("thinking")
  })

  test("MC/DC and BVA for overlays: strained, low_battery, tired, and suppression", () => {
    const config = { ...defaults, cpuStrained: 80, memoryStrained: 85, lowBattery: 15 }

    // Strained: cpu >= cpuStrained || memory >= memoryStrained
    expect(deriveOverlays({ ...initial, cpu: 79, memory: 84 }, config)).not.toContain("strained")
    expect(deriveOverlays({ ...initial, cpu: 80, memory: 0 }, config)).toContain("strained")
    expect(deriveOverlays({ ...initial, cpu: 0, memory: 85 }, config)).toContain("strained")

    // Tired: facts.late
    expect(deriveOverlays({ ...initial, late: false }, config)).not.toContain("tired")
    expect(deriveOverlays({ ...initial, late: true }, config)).toContain("tired")

    // Low battery: !!battery && !battery.charging && battery.level <= lowBattery
    expect(deriveOverlays({ ...initial, battery: undefined }, config)).not.toContain("low_battery")
    expect(deriveOverlays({ ...initial, battery: { level: 10, charging: true } }, config)).not.toContain("low_battery")
    expect(deriveOverlays({ ...initial, battery: { level: 16, charging: false } }, config)).not.toContain("low_battery")
    expect(deriveOverlays({ ...initial, battery: { level: 15, charging: false } }, config)).toContain("low_battery")
    expect(deriveOverlays({ ...initial, battery: { level: 0, charging: false } }, config)).toContain("low_battery")

    // Fullscreen or DND suppresses all overlays
    expect(deriveOverlays({ ...initial, fullscreen: true, late: true, cpu: 99 }, config)).toEqual([])
    expect(deriveOverlays({ ...initial, dnd: true, late: true, cpu: 99 }, config)).toEqual([])
  })
})
