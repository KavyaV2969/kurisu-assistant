import type { CharacterUsage, CharacterUsageLane, NarrationReason } from "../contract"

/** The rolling window the request limit counts over, ms. */
export const USAGE_WINDOW_MS = 60 * 60 * 1_000

/** Most latency samples kept per lane for the rolling mean. */
const LATENCY_SAMPLES = 32

/** How one admitted provider call ended, as the transport classifies it. */
export type UsageOutcome = "ready" | "failed" | "cancelled" | "timeout"

/** One lane's view of the meter, handed to a single provider call. */
export interface CharacterMeter {
  /** Counts one provider call against the hourly limit. False when the limit is reached: send nothing. */
  admit(): boolean
  /** Records how an admitted call ended and how long it took. */
  settle(outcome: UsageOutcome, ms: number): void
}

/**
 * Main's bounded record of character provider use: request counts, outcomes and latency per lane, plus an optional
 * request-count limit over a rolling hour. Usage is a count of requests, never tokens or money: the generate route
 * reports no usage, so cost stays unknown. State is in memory and resets with the instance.
 */
export function createCharacterUsage(input: { readonly limit: () => number }) {
  const admitted: number[] = []
  const lanes = new Map<CharacterUsageLane, LaneCounts>()
  let refused = 0
  const invalid = new Map<CharacterUsageLane, number>()
  const skipped = new Map<NarrationReason, number>()
  const since = Date.now()

  const lane = (name: CharacterUsageLane) => {
    const existing = lanes.get(name)

    if (existing) return existing
    const created: LaneCounts = { requests: 0, ready: 0, failed: 0, cancelled: 0, timeout: 0, latency: [] }
    lanes.set(name, created)

    return created
  }

  const prune = (now: number) => {
    while (admitted.length > 0 && (admitted[0] ?? now) <= now - USAGE_WINDOW_MS) admitted.shift()
  }

  return {
    meter(name: CharacterUsageLane): CharacterMeter {
      return {
        admit() {
          const now = Date.now()
          prune(now)
          const limit = input.limit()

          if (limit > 0 && admitted.length >= limit) {
            refused += 1

            return false
          }

          admitted.push(now)
          lane(name).requests += 1

          return true
        },
        settle(outcome, ms) {
          const counts = lane(name)
          counts[outcome] += 1

          if (outcome !== "ready") return
          counts.latency.push(Math.max(0, Math.round(ms)))

          if (counts.latency.length > LATENCY_SAMPLES) counts.latency.shift()
        },
      }
    },

    /** Counts a decoded response that failed validation. */
    invalidOutput(name: CharacterUsageLane) {
      invalid.set(name, (invalid.get(name) ?? 0) + 1)
    },

    /** Counts a narration candidate that was skipped or superseded, by its fixed reason. */
    skipped(reason: NarrationReason) {
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
    },

    snapshot(): CharacterUsage {
      const now = Date.now()
      prune(now)

      return {
        since,
        limit: input.limit(),
        windowRequests: admitted.length,
        refused,
        usage: "unknown",
        lanes: (["chat", "live", "final"] as const).map((name) => {
          const counts = lane(name)
          const samples = counts.latency

          const counted = {
            lane: name,
            requests: counts.requests,
            ready: counts.ready,
            failed: counts.failed,
            cancelled: counts.cancelled,
            timeout: counts.timeout,
            invalidOutput: invalid.get(name) ?? 0,
          }

          if (samples.length === 0) return counted

          return { ...counted, meanLatencyMs: Math.round(samples.reduce((sum, value) => sum + value, 0) / samples.length) }
        }),
        skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count })),
      }
    },
  }
}

type LaneCounts = {
  requests: number
  ready: number
  failed: number
  cancelled: number
  timeout: number
  latency: number[]
}
