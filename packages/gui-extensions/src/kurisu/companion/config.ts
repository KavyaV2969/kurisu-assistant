import { Schema } from "effect"

/**
 * Thresholds for the state machine (SPEC.md §2: "all thresholds live in config"). Times are seconds unless named in
 * milliseconds. Decoded with `Thresholds`, so a stored value that is out of range falls back to the defaults.
 */
export const Thresholds = Schema.Struct({
  /** Idle seconds before `bored` (N). */
  boredAfter: Schema.Number.check(Schema.isGreaterThan(0)),
  /** Idle seconds before `sleeping` (M). Late at night, `bored` turns into `sleeping` instead. */
  sleepAfter: Schema.Number.check(Schema.isGreaterThan(0)),
  /** Seconds of continuous tool work before `long_task` (T). */
  longTaskAfter: Schema.Number.check(Schema.isGreaterThan(0)),
  /** CPU percent at or above which `strained` applies. */
  cpuStrained: Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  /** Memory percent at or above which `strained` applies. */
  memoryStrained: Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  /** Battery percent at or below which `low_battery` applies while not charging. */
  lowBattery: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  /** Local hour (0–23) when late night begins. */
  lateFrom: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  /** Local hour (0–23) when late night ends. */
  lateUntil: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  /** How long `finished` shows, milliseconds. */
  finishedMs: Schema.Number.check(Schema.isGreaterThan(0)),
  /** How long `error` shows, milliseconds. */
  errorMs: Schema.Number.check(Schema.isGreaterThan(0)),
  /** How long `waking` shows, milliseconds. */
  wakingMs: Schema.Number.check(Schema.isGreaterThan(0)),
  /** The least time `thinking` shows once a turn starts, milliseconds, so instant replies still read as work. */
  minThinkingMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
})

/** Validated thresholds. */
export type Thresholds = typeof Thresholds.Type

/** Defaults: bored after 5 minutes, asleep after 20, long task after 30 seconds, late night 23:00–06:00. */
export const defaults: Thresholds = {
  boredAfter: 300,
  sleepAfter: 1200,
  longTaskAfter: 30,
  cpuStrained: 85,
  memoryStrained: 90,
  lowBattery: 15,
  lateFrom: 23,
  lateUntil: 6,
  finishedMs: 2000,
  errorMs: 3000,
  wakingMs: 1500,
  minThinkingMs: 600,
}

/**
 * Whether an hour is inside the late-night window, which may wrap past midnight.
 *
 * @param hour - Local hour, 0–23.
 * @param config - Thresholds.
 * @returns True late at night.
 */
export function isLate(hour: number, config: Thresholds): boolean {
  if (config.lateFrom === config.lateUntil) return false

  if (config.lateFrom < config.lateUntil) return hour >= config.lateFrom && hour < config.lateUntil

  return hour >= config.lateFrom || hour < config.lateUntil
}
