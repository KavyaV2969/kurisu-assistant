import { isLate, type Thresholds } from "./config"
import type { Battery, CompanionEvent, RunProblem } from "./events"
import { overlays as overlayOrder, type CharacterState, type CharacterView, type Overlay, type ShortState } from "./states"

/**
 * The facts the state is derived from. Events only update facts; the state itself is computed by `derive`, so every
 * priority rule lives in one place and a state can never be "left behind" by a missed transition.
 */
export interface Facts {
  /** A fullscreen app is in the foreground. */
  readonly fullscreen: boolean
  /** Do-not-disturb or quiet hours. */
  readonly dnd: boolean
  /** Ids of permission requests waiting for the user. */
  readonly permissions: readonly string[]
  readonly questions: readonly string[]
  /** The microphone is capturing or the user is typing. */
  readonly listening: boolean
  /** Synthesised speech is playing. */
  readonly speaking: boolean
  /** Generations and agent turns in progress, with whether their first output arrived. */
  readonly generations: readonly Generation[]
  /** Ids of tool calls in progress. */
  readonly tools: readonly string[]
  /** When tool work began (first tool started with none running), epoch ms. */
  readonly workingSince: number | undefined
  /** `thinking` shows at least until then, epoch ms (see `Thresholds.minThinkingMs`). */
  readonly thinkingUntil: number | undefined
  /** Short states and when each ends, epoch ms. */
  readonly short: readonly Timed[]
  /** A turn finished while the user was away and they have not noticed yet. */
  readonly attention: boolean
  /** The user is not looking at a companion surface. */
  readonly away: boolean
  /** System-wide input idle time, seconds. */
  readonly idleSeconds: number
  /** The last reported local hour is late at night. */
  readonly late: boolean
  /** CPU percent. */
  readonly cpu: number
  /** Memory percent. */
  readonly memory: number
  /** Battery, when the machine has one. */
  readonly battery: Battery | undefined
  /** Tasks with an operational problem, by task id. */
  readonly problems: readonly { readonly id: string; readonly problem: RunProblem }[]
}

/** One generation or agent turn in progress. */
export interface Generation {
  /** The id its start and end events share. */
  readonly id: string
  /** Its first output arrived. */
  readonly started: boolean
}

/** A short state and when it ends. */
export interface Timed {
  /** The state. */
  readonly state: ShortState
  /** When it ends, epoch ms. */
  readonly until: number
}

/** Facts before any event: visible, idle, nothing running. */
export const initial: Facts = {
  fullscreen: false,
  dnd: false,
  permissions: [],
  questions: [],
  listening: false,
  speaking: false,
  generations: [],
  tools: [],
  workingSince: undefined,
  thinkingUntil: undefined,
  short: [],
  attention: false,
  away: false,
  idleSeconds: 0,
  late: false,
  cpu: 0,
  memory: 0,
  battery: undefined,
  problems: [],
}

const without = (list: readonly string[], id: string) => list.filter((item) => item !== id)

const withOnce = (list: readonly string[], id: string) => (list.includes(id) ? list : [...list, id])

const idleFamily = (facts: Facts, config: Thresholds): CharacterState => {
  if (facts.idleSeconds >= config.sleepAfter || (facts.late && facts.idleSeconds >= config.boredAfter)) return "sleeping"

  return facts.idleSeconds >= config.boredAfter ? "bored" : "idle"
}

const durations = (config: Thresholds): Readonly<Record<ShortState, number>> => ({
  finished: config.finishedMs,
  error: config.errorMs,
  waking: config.wakingMs,
})

const flash = (facts: Facts, state: ShortState, now: number, config: Thresholds): Facts => ({
  ...facts,
  short: [...facts.short.filter((item) => item.state !== state), { state, until: now + durations(config)[state] }],
})

const live = (facts: Facts, state: ShortState, now: number) =>
  facts.short.some((item) => item.state === state && item.until > now)

/**
 * The base state the facts call for, in the spec's priority order: `hidden` > `needs_permission` > `needs_answer` > `error` >
 * `listening` > `speaking` > `working`/`long_task` > `thinking` > `finished` > `attention` > `waking` > idle family.
 *
 * @param facts - The facts.
 * @param now - The current time, epoch ms.
 * @param config - Thresholds.
 * @returns The state.
 */
export function derive(facts: Facts, now: number, config: Thresholds): CharacterState {
  if (facts.fullscreen || facts.dnd) return "hidden"

  if (facts.permissions.length > 0) return "needs_permission"

  if (facts.questions.length > 0) return "needs_answer"

  if (live(facts, "error", now)) return "error"

  if (facts.listening) return "listening"

  // Speaking means audible speech only; text arriving (agent commentary, revealed dialogue) is not speech.
  if (facts.speaking) return "speaking"

  if (facts.tools.length > 0)
    return facts.workingSince !== undefined && now - facts.workingSince >= config.longTaskAfter * 1000
      ? "long_task"
      : "working"

  if (facts.generations.length > 0 || (facts.thinkingUntil ?? 0) > now) return "thinking"

  if (live(facts, "finished", now)) return "finished"

  if (facts.attention) return "attention"

  if (live(facts, "waking", now)) return "waking"

  return idleFamily(facts, config)
}

/**
 * The overlays that apply, in a fixed order. None while hidden.
 *
 * @param facts - The facts.
 * @param config - Thresholds.
 * @returns The overlays.
 */
export function deriveOverlays(facts: Facts, config: Thresholds): readonly Overlay[] {
  if (facts.fullscreen || facts.dnd) return []

  const active: Readonly<Record<Overlay, boolean>> = {
    disconnected: facts.problems.some((item) => item.problem === "disconnected"),
    unsure: facts.problems.some((item) => item.problem === "unsure"),
    strained: facts.cpu >= config.cpuStrained || facts.memory >= config.memoryStrained,
    tired: facts.late,
    low_battery: !!facts.battery && !facts.battery.charging && facts.battery.level <= config.lowBattery,
  }

  return overlayOrder.filter((overlay) => active[overlay])
}

// Input that shows the user is back: it wakes a sleeping character.
const wakes = (event: CompanionEvent, config: Thresholds) =>
  event.type === "USER_INPUT" ||
  event.type === "LISTENING_START" ||
  (event.type === "IDLE_TICK" && event.idleSeconds < config.boredAfter)

const apply = (facts: Facts, event: CompanionEvent, now: number, config: Thresholds): Facts => {
  switch (event.type) {
    case "USER_INPUT":
      return { ...facts, idleSeconds: 0, attention: false }
    case "LISTENING_START":
      return { ...facts, listening: true, idleSeconds: 0 }
    case "LISTENING_END":
      return { ...facts, listening: false }
    case "GEN_START": {
      if (facts.generations.some((item) => item.id === event.id)) return facts
      const idle = facts.generations.length === 0

      return {
        ...facts,
        generations: [...facts.generations, { id: event.id, started: false }],
        thinkingUntil: idle ? now + config.minThinkingMs : facts.thinkingUntil,
      }
    }

    case "FIRST_TOKEN":
      return {
        ...facts,
        generations: facts.generations.map((item) => (item.id === event.id ? { ...item, started: true } : item)),
      }
    case "GEN_END": {
      // An end for a turn that never started (a snapshot of an idle run, a repeat) changes nothing.
      if (!facts.generations.some((item) => item.id === event.id)) return facts

      const ended = { ...facts, generations: facts.generations.filter((item) => item.id !== event.id) }
      const noticed = facts.away ? { ...ended, attention: true } : ended

      // Success follows the least thinking time instead of being hidden behind it.
      return event.ok ? flash(noticed, "finished", Math.max(now, facts.thinkingUntil ?? now), config) : noticed
    }

    case "SPEAKING_START":
      return { ...facts, speaking: true }
    case "SPEAKING_END":
      return { ...facts, speaking: false }
    case "TOOL_START": {
      const tools = withOnce(facts.tools, event.id)

      return { ...facts, tools, workingSince: facts.tools.length === 0 ? now : facts.workingSince }
    }

    case "TOOL_END": {
      const tools = without(facts.tools, event.id)
      const next = { ...facts, tools, workingSince: tools.length === 0 ? undefined : facts.workingSince }

      return event.ok ? next : flash(next, "error", now, config)
    }

    case "PERMISSION_REQUESTED":
      return { ...facts, permissions: withOnce(facts.permissions, event.id) }
    case "PERMISSION_RESOLVED":
      return { ...facts, permissions: without(facts.permissions, event.id) }
    case "QUESTION_ASKED":
      return { ...facts, questions: withOnce(facts.questions, event.id) }
    case "QUESTION_RESOLVED":
      return { ...facts, questions: without(facts.questions, event.id) }
    case "ERROR":
      return flash(facts, "error", now, config)
    case "IDLE_TICK":
      return { ...facts, idleSeconds: event.idleSeconds, late: isLate(event.hour, config) }
    case "FULLSCREEN_ON":
      return { ...facts, fullscreen: true }
    case "FULLSCREEN_OFF":
      return { ...facts, fullscreen: false }
    case "DND_ON":
      return { ...facts, dnd: true }
    case "DND_OFF":
      return { ...facts, dnd: false }
    case "SYSTEM_STATS":
      return { ...facts, cpu: event.cpu, memory: event.memory, battery: event.battery }
    case "PRESENCE":
      return { ...facts, away: event.away, attention: event.away ? facts.attention : false }
    case "NOTICED":
      return { ...facts, attention: false }
    case "RUN_PROBLEM": {
      const others = facts.problems.filter((item) => item.id !== event.id)

      return { ...facts, problems: event.problem ? [...others, { id: event.id, problem: event.problem }] : others }
    }
  }
}

/**
 * Applies one event. Expired short states are dropped first; input while asleep starts `waking`.
 *
 * @param facts - The facts before the event.
 * @param event - The event.
 * @param now - The current time, epoch ms.
 * @param config - Thresholds.
 * @returns The facts after it.
 */
export function reduce(facts: Facts, event: CompanionEvent, now: number, config: Thresholds): Facts {
  const current = { ...facts, short: facts.short.filter((item) => item.until > now) }
  const asleep = derive(current, now, config) === "sleeping"
  const next = apply(current, event, now, config)

  return asleep && wakes(event, config) ? flash(next, "waking", now, config) : next
}

/**
 * The next time the state can change without an event (a short state ending, work becoming a long task), so the
 * owner can schedule one `tick` instead of polling.
 *
 * @param facts - The facts.
 * @param now - The current time, epoch ms.
 * @param config - Thresholds.
 * @returns The time, or undefined when only an event can change the state.
 */
export function nextChange(facts: Facts, now: number, config: Thresholds): number | undefined {
  const times = [...facts.short.map((item) => item.until), facts.thinkingUntil ?? 0].filter((until) => until > now)

  if (facts.tools.length > 0 && facts.workingSince !== undefined) {
    const long = facts.workingSince + config.longTaskAfter * 1000

    if (long > now) times.push(long)
  }

  return times.length > 0 ? Math.min(...times) : undefined
}

/** The single owner of the character's state (SPEC.md §2). It holds no timers: the owner calls `tick`. */
export interface CharacterStateMachine {
  /**
   * Applies an event.
   *
   * @param event - The event.
   * @param now - The current time, epoch ms.
   * @returns The view after it.
   */
  dispatch(event: CompanionEvent, now: number): CharacterView
  /**
   * Re-evaluates time-based rules (short states ending, long tasks).
   *
   * @param now - The current time, epoch ms.
   * @returns The view.
   */
  tick(now: number): CharacterView
  /** The current view. */
  view(): CharacterView
  /** See `nextChange`. */
  nextChange(): number | undefined
  /**
   * Replaces the thresholds; the state is re-derived at once.
   *
   * @param config - New thresholds.
   * @param now - The current time, epoch ms.
   */
  configure(config: Thresholds, now: number): void
  /**
   * Listens to view changes (state or overlays); not called for events that change nothing visible.
   *
   * @param listener - Receives the new view.
   * @returns Removes the listener.
   */
  subscribe(listener: (view: CharacterView) => void): () => void
}

/**
 * Creates the state machine.
 *
 * @param config - Thresholds.
 * @param now - The creation time, epoch ms.
 * @returns The machine.
 */
export function createStateMachine(config: Thresholds, now: number): CharacterStateMachine {
  let thresholds = config
  let facts = initial

  // The projection a deliberately summoned surface shows: the same facts without the ambient suppression.
  const unsuppressed = (at: number) => {
    const open = { ...facts, fullscreen: false, dnd: false }

    return { state: derive(open, at, thresholds), overlays: deriveOverlays(open, thresholds) }
  }

  const same = (a: readonly Overlay[], b: readonly Overlay[]) =>
    a.length === b.length && a.every((overlay, index) => overlay === b[index])

  let current: CharacterView = {
    state: derive(facts, now, thresholds),
    overlays: [],
    since: now,
    revealed: unsuppressed(now),
  }

  let clock = now
  const listeners = new Set<(view: CharacterView) => void>()

  const settle = (at: number) => {
    clock = Math.max(clock, at)
    const state = derive(facts, clock, thresholds)
    const overlays = deriveOverlays(facts, thresholds)
    const revealed = unsuppressed(clock)

    const changed =
      state !== current.state ||
      !same(overlays, current.overlays) ||
      revealed.state !== current.revealed.state ||
      !same(revealed.overlays, current.revealed.overlays)

    if (!changed) return current
    current = { state, overlays, since: state === current.state ? current.since : clock, revealed }

    for (const listener of [...listeners]) listener(current)

    return current
  }

  return {
    dispatch(event, at) {
      facts = reduce(facts, event, Math.max(clock, at), thresholds)

      return settle(at)
    },
    tick: (at) => settle(at),
    view: () => current,
    nextChange: () => nextChange(facts, clock, thresholds),
    configure(next, at) {
      thresholds = next
      settle(at)
    },
    subscribe(listener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
}
