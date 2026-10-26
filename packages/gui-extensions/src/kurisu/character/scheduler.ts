/**
 * The one local capacity authority for character generation. Chat has the highest priority, then final narration,
 * then routine live narration. A slot is physical: it stays occupied until the request's transport finalizer releases
 * it, so an aborted request whose provider has not answered yet still counts. Waiting never exceeds the limit; a waiter
 * that runs out of time asks its owner to answer `busy` or `contended` instead.
 */

/** The three optional or interactive generation lanes. */
export type GenerationLane = "chat" | "final" | "live"

/** One occupied local request slot. `release` is idempotent and must run in the transport's finalizer. */
export interface GenerationSlot {
  /** The lane this slot was granted for. */
  readonly lane: GenerationLane
  /** Frees this slot exactly once. A late finalizer releases only the slot it was granted. */
  release(): void
}

export interface GenerationSlots {
  /** Reserves a free slot immediately, or returns undefined when all slots are occupied. */
  tryReserve(lane: GenerationLane): GenerationSlot | undefined
  /**
   * Reserves a slot, waiting in lane priority order. Resolves undefined when every slot stayed occupied until the
   * signal aborted; the caller owns the deadline and the user-facing result.
   */
  reserve(lane: GenerationLane, signal?: AbortSignal): Promise<GenerationSlot | undefined>
  /** Slots in use now, optionally for one lane. */
  occupied(lane?: GenerationLane): number
  /** Free slots now. */
  free(): number
}

const priority: Readonly<Record<GenerationLane, number>> = { chat: 0, final: 1, live: 2 }

type Waiter = {
  readonly lane: GenerationLane
  readonly settle: (slot: GenerationSlot | undefined) => void
  readonly abort?: AbortSignal
  readonly onAbort: () => void
}

export function createGenerationSlots(input: { readonly limit: number }): GenerationSlots {
  if (!Number.isInteger(input.limit) || input.limit < 1) throw new Error("generation slot limit must be positive")

  const waiters: Waiter[] = []
  let occupied = 0
  let next = 0
  const open = new Map<number, GenerationLane>()

  const take = (lane: GenerationLane): GenerationSlot => {
    const id = ++next
    occupied += 1
    open.set(id, lane)
    let released = false

    return {
      lane,
      release() {
        if (released) return
        released = true
        occupied -= 1
        open.delete(id)
        drain()
      },
    }
  }

  const drain = () => {
    while (occupied < input.limit && waiters.length > 0) {
      waiters.sort((left, right) => priority[left.lane] - priority[right.lane])
      const waiter = waiters.shift()

      if (!waiter) return
      waiter.abort?.removeEventListener("abort", waiter.onAbort)

      if (waiter.abort?.aborted) {
        waiter.settle(undefined)

        continue
      }

      waiter.settle(take(waiter.lane))
    }
  }

  const reserve = (lane: GenerationLane, signal?: AbortSignal): Promise<GenerationSlot | undefined> => {
    if (signal?.aborted) return Promise.resolve(undefined)

    if (occupied < input.limit) return Promise.resolve(take(lane))

    return new Promise((settle) => {
      const remove = () => {
        const index = waiters.indexOf(waiter)

        if (index >= 0) waiters.splice(index, 1)
      }

      const waiter: Waiter = {
        lane,
        settle,
        abort: signal,
        onAbort: () => {
          remove()
          settle(undefined)
        },
      }

      signal?.addEventListener("abort", waiter.onAbort, { once: true })
      waiters.push(waiter)
    })
  }

  return {
    tryReserve(lane) {
      return occupied < input.limit ? take(lane) : undefined
    },
    reserve,
    occupied(lane) {
      if (lane === undefined) return occupied

      return [...open.values()].filter((value) => value === lane).length
    },
    free: () => Math.max(0, input.limit - occupied),
  }
}
