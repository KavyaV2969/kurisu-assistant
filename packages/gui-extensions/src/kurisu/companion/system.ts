import type { Battery } from "./events"

// Pure helpers for the companion's system awareness (SPEC.md §2 overlays, Phase 3). Main samples the system; these turn
// the samples into the numbers the state machine reads, so they are tested without Electron.

/** CPU time counters, as `os.cpus()[n].times` gives them, summed over all cores. */
export interface CpuTimes {
  /** Time spent idle, ms. */
  readonly idle: number
  /** Time in every mode, idle included, ms. */
  readonly total: number
}

/**
 * Sums the per-core counters of `os.cpus()`.
 *
 * @param cores - Each core's times.
 * @returns The totals.
 */
export function cpuTimes(
  cores: readonly { readonly times: { readonly user: number; readonly nice: number; readonly sys: number; readonly idle: number; readonly irq: number } }[],
): CpuTimes {
  return cores.reduce(
    (sum, core) => {
      const { user, nice, sys, idle, irq } = core.times

      return { idle: sum.idle + idle, total: sum.total + user + nice + sys + idle + irq }
    },
    { idle: 0, total: 0 },
  )
}

/**
 * CPU use between two samples, in percent of all cores. Zero when no time passed or the counters went backwards (a
 * counter reset).
 *
 * @param previous - The earlier sample.
 * @param next - The later sample.
 * @returns 0–100.
 */
export function cpuPercent(previous: CpuTimes, next: CpuTimes): number {
  const total = next.total - previous.total
  const idle = next.idle - previous.idle

  if (total <= 0 || idle < 0) return 0

  return Math.min(100, Math.max(0, Math.round((1 - idle / total) * 100)))
}

/**
 * Memory in use, in percent.
 *
 * @param free - Free bytes.
 * @param total - Total bytes.
 * @returns 0–100; 0 when the total is unknown.
 */
export function memoryPercent(free: number, total: number): number {
  if (total <= 0) return 0

  return Math.min(100, Math.max(0, Math.round((1 - free / total) * 100)))
}

/** The fields of Windows' `SYSTEM_POWER_STATUS` that matter here. */
export interface PowerStatus {
  /** 0 offline (battery), 1 online (mains), 255 unknown. */
  readonly ACLineStatus: number
  /** Bit flags; 128 means no system battery, 255 unknown. */
  readonly BatteryFlag: number
  /** 0–100, or 255 when unknown. */
  readonly BatteryLifePercent: number
}

/**
 * The battery from a power status: undefined on machines without one or when the level is unknown, so desktops never
 * show `low_battery`.
 *
 * @param status - The power status.
 * @returns The battery, or undefined.
 */
export function batteryFrom(status: PowerStatus): Battery | undefined {
  const absent = status.BatteryFlag === 255 || (status.BatteryFlag & 128) !== 0

  if (absent || status.BatteryLifePercent > 100) return undefined

  return { level: status.BatteryLifePercent, charging: status.ACLineStatus === 1 }
}

/** Quiet hours: local hours, `from` inclusive and `until` exclusive; the window may wrap past midnight. */
export interface QuietHours {
  readonly from: number
  readonly until: number
}

/**
 * Whether an hour is inside quiet hours. Equal bounds mean no quiet hours.
 *
 * @param hour - Local hour, 0–23.
 * @param quiet - The quiet hours, if any.
 * @returns True inside them.
 */
export function isQuiet(hour: number, quiet: QuietHours | undefined): boolean {
  if (!quiet || quiet.from === quiet.until) return false

  if (quiet.from < quiet.until) return hour >= quiet.from && hour < quiet.until

  return hour >= quiet.from || hour < quiet.until
}
