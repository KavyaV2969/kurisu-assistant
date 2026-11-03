/**
 * Events the companion's state machine consumes (SPEC.md §2). Sources map their own facts to these: C's observations
 * and snapshots, B's character generation, the companion windows and main's system pollers. Nothing else changes the
 * character's state.
 */
export type CompanionEvent =
  /** The user sent input (typed, dictated or a command). Wakes the character and counts as activity. */
  | { readonly type: "USER_INPUT" }
  /** The microphone is capturing, or the user is typing in the bubble. */
  | { readonly type: "LISTENING_START" }
  /** Capture or typing stopped. */
  | { readonly type: "LISTENING_END" }
  /** A generation or agent turn started; `id` pairs it with its end. */
  | { readonly type: "GEN_START"; readonly id: string }
  /** The first output of that generation arrived. */
  | { readonly type: "FIRST_TOKEN"; readonly id: string }
  /** That generation or turn ended; `ok` is false for an error or interruption. */
  | { readonly type: "GEN_END"; readonly id: string; readonly ok: boolean }
  /** Synthesised speech started playing. */
  | { readonly type: "SPEAKING_START" }
  /** Synthesised speech stopped. */
  | { readonly type: "SPEAKING_END" }
  /** A tool call started; `id` pairs it with its end. */
  | { readonly type: "TOOL_START"; readonly id: string }
  /** That tool call ended. */
  | { readonly type: "TOOL_END"; readonly id: string; readonly ok: boolean }
  /** The agent waits for the user's approval of one request. */
  | { readonly type: "PERMISSION_REQUESTED"; readonly id: string }
  /** That request left the pending set (answered, cancelled or gone; never evidence of approval). */
  | { readonly type: "PERMISSION_RESOLVED"; readonly id: string }
  /** The agent waits for the user's answer to one question. */
  | { readonly type: "QUESTION_ASKED"; readonly id: string }
  /** That question left the pending set (answered, dismissed or gone). */
  | { readonly type: "QUESTION_RESOLVED"; readonly id: string }
  /** A tool or model error happened. */
  | { readonly type: "ERROR" }
  /** System-wide input idle time, and the local hour (0–23) for late-night rules. */
  | { readonly type: "IDLE_TICK"; readonly idleSeconds: number; readonly hour: number }
  /** A fullscreen app took the foreground. */
  | { readonly type: "FULLSCREEN_ON" }
  /** No fullscreen app any more. */
  | { readonly type: "FULLSCREEN_OFF" }
  /** Do-not-disturb (or quiet hours) began. */
  | { readonly type: "DND_ON" }
  /** Do-not-disturb ended. */
  | { readonly type: "DND_OFF" }
  /** Resource use: CPU and memory in percent; battery when the machine has one. */
  | { readonly type: "SYSTEM_STATS"; readonly cpu: number; readonly memory: number; readonly battery: Battery | undefined }
  /** Whether the user is looking at a companion surface; finishing while away raises `attention`. */
  | { readonly type: "PRESENCE"; readonly away: boolean }
  /** The user saw the character after `attention`. */
  | { readonly type: "NOTICED" }
  /**
   * A task's operational problem, from C's snapshot: its connection is lost, or its state is unknown or suspended.
   * `problem` undefined clears it (connected again, or the task ended).
   */
  | { readonly type: "RUN_PROBLEM"; readonly id: string; readonly problem: RunProblem | undefined }

/** A task problem the character keeps showing while it lasts. */
export type RunProblem = "disconnected" | "unsure"

/** Battery state from the system. */
export interface Battery {
  /** Charge in percent, 0–100. */
  readonly level: number
  /** The machine is on mains power. */
  readonly charging: boolean
}

/** Every event type, for harnesses and exhaustive checks. */
export const eventTypes = [
  "USER_INPUT",
  "LISTENING_START",
  "LISTENING_END",
  "GEN_START",
  "FIRST_TOKEN",
  "GEN_END",
  "SPEAKING_START",
  "SPEAKING_END",
  "TOOL_START",
  "TOOL_END",
  "PERMISSION_REQUESTED",
  "PERMISSION_RESOLVED",
  "QUESTION_ASKED",
  "QUESTION_RESOLVED",
  "ERROR",
  "IDLE_TICK",
  "FULLSCREEN_ON",
  "FULLSCREEN_OFF",
  "DND_ON",
  "DND_OFF",
  "SYSTEM_STATS",
  "PRESENCE",
  "NOTICED",
  "RUN_PROBLEM",
] as const satisfies readonly CompanionEvent["type"][]

/** A typed publish/subscribe channel for companion events. */
export interface EventBus {
  /**
   * Delivers an event to every listener, in subscription order.
   *
   * @param event - The event.
   */
  emit(event: CompanionEvent): void
  /**
   * Listens to every event.
   *
   * @param listener - Receives each event.
   * @returns Removes the listener.
   */
  subscribe(listener: (event: CompanionEvent) => void): () => void
}

/**
 * Creates an event bus. A listener that throws does not stop the others.
 *
 * @param report - Receives a listener's error; defaults to ignoring it.
 * @returns The bus.
 */
export function createEventBus(report: (error: Error) => void = () => undefined): EventBus {
  const listeners = new Set<(event: CompanionEvent) => void>()

  return {
    emit(event) {
      for (const listener of [...listeners]) {
        try {
          listener(event)
        } catch (cause) {
          report(cause instanceof Error ? cause : new Error(String(cause)))
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
}
