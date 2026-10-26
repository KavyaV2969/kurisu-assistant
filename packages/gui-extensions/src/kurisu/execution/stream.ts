import type { Log, ServerEndpoints } from "../../sdk/main"
import type { Connection, ServerId } from "../contract"
import { connect, type NativeConnection } from "../native"

// One public `event.subscribe()` consumer per tracked server, shared by every run and window on it. Each connection
// attempt is a generation: callers capture the generation they started under and drop results once it is no longer
// current. Nothing here interrupts, deletes or resumes anything native.

/** Reconnect delays after a stream ends, fails, overflows or stalls, in seconds; the last repeats. */
const BACKOFF = [1, 2, 4, 8, 16, 30]

/** The service sends a heartbeat every 15 seconds; three missed ones mean the stream stalled. */
const STALL = 45_000

/** How often a tracked server's endpoint is re-resolved to notice a changed URL or credential. */
const ENDPOINT_CHECK = 15_000

const STALL_CHECK = 5_000

export type StreamEnd = "ended" | "failed" | "stalled" | "endpoint-changed" | "untracked"

type Entry = {
  generation: number
  attempt: number
  controller?: AbortController
  connection?: NativeConnection
  connected: boolean
  activity: number
  stalled: boolean
  retry?: ReturnType<typeof setTimeout>
  status: Connection
}

/** Event as it arrives, before the observer validates it. */
type Wire = { readonly type: string }

export function createStreams(input: {
  readonly endpoints: ServerEndpoints
  readonly signal: AbortSignal
  readonly log: Log
  /** The stream delivered `server.connected` for this generation: events from here on are not missed. */
  readonly connected: (server: ServerId, generation: number) => void
  /** One event; must not await anything. */
  readonly event: (server: ServerId, generation: number, event: Wire) => void
  /** The generation's stream stopped; current state is uncertain until the next connection reconciles. */
  readonly disconnected: (server: ServerId, generation: number, reason: StreamEnd) => void
}) {
  const entries = new Map<ServerId, Entry>()

  const status = (state: Connection["state"], previous?: Connection): Connection => ({
    state,
    since: Date.now(),
    lastConnectedAt: previous?.lastConnectedAt,
  })

  const stop = (entry: Entry) => {
    entry.controller?.abort()
    entry.controller = undefined
    entry.connection = undefined
    entry.connected = false

    if (entry.retry) clearTimeout(entry.retry)
    entry.retry = undefined
  }

  // Starts a new generation now. Endpoint information is resolved afresh for every attempt.
  const start = (server: ServerId, entry: Entry) => {
    stop(entry)
    entry.generation += 1
    const generation = entry.generation
    const connection = connect(input.endpoints, server)

    if (!connection) {
      entry.status = status("unavailable", entry.status)
      schedule(server, entry)

      return
    }

    const controller = new AbortController()
    entry.controller = controller
    entry.connection = connection
    entry.activity = Date.now()
    entry.stalled = false
    entry.status = status(entry.status.lastConnectedAt === undefined ? "disconnected" : "reconnecting", entry.status)
    void consume(server, entry, generation, connection, AbortSignal.any([controller.signal, input.signal]))
  }

  const consume = async (
    server: ServerId,
    entry: Entry,
    generation: number,
    connection: NativeConnection,
    signal: AbortSignal,
  ) => {
    const reason = await read(server, entry, generation, connection, signal)

    if (entry.generation !== generation || input.signal.aborted) return
    // Only a generation that delivered `server.connected` ends an outage's start; failed attempts are the same outage.
    const lost = entry.connected
    entry.connected = false
    entry.connection = undefined
    entry.status = status("reconnecting", entry.status)
    input.log.write("warn", "kurisu execution stream stopped", { server, reason })

    if (lost) input.disconnected(server, generation, entry.stalled ? "stalled" : reason)
    schedule(server, entry)
  }

  // Reads until the stream ends. Iterating is what connects: `subscribe()` alone sends nothing.
  const read = async (
    server: ServerId,
    entry: Entry,
    generation: number,
    connection: NativeConnection,
    signal: AbortSignal,
  ): Promise<StreamEnd> => {
    const touch = () => {
      if (entry.generation === generation) entry.activity = Date.now()
    }

    const events = connection.client.event.subscribe({ signal, onActivity: touch })

    try {
      for await (const event of events) {
        if (entry.generation !== generation) return "ended"
        touch()

        if (event.type === "server.connected") {
          entry.connected = true
          entry.attempt = 0
          entry.status = { state: "connected", since: Date.now(), lastConnectedAt: Date.now() }
          input.connected(server, generation)
          continue
        }

        input.event(server, generation, event)
      }

      return "ended"
    } catch {
      // Transport errors, authentication failures and subscriber overflow all end the stream the same way.
      return "failed"
    }
  }

  const schedule = (server: ServerId, entry: Entry) => {
    if (input.signal.aborted) return
    const delay = BACKOFF[Math.min(entry.attempt, BACKOFF.length - 1)] * 1000
    entry.attempt += 1
    entry.retry = setTimeout(() => {
      entry.retry = undefined

      if (entries.get(server) === entry) start(server, entry)
    }, delay)
  }

  const stallCheck = setInterval(() => {
    for (const entry of entries.values()) {
      if (!entry.controller || Date.now() - entry.activity <= STALL) continue
      entry.stalled = true
      entry.controller.abort()
    }
  }, STALL_CHECK)

  // A changed URL or credential replaces the generation; comparison data never leaves memory.
  const endpointCheck = setInterval(() => {
    for (const [server, entry] of entries) {
      const fingerprint = connect(input.endpoints, server)?.fingerprint

      if (!entry.connection || fingerprint === entry.connection.fingerprint) continue
      const generation = entry.generation
      input.log.write("info", "kurisu execution endpoint changed", { server })
      start(server, entry)
      input.disconnected(server, generation, "endpoint-changed")
    }
  }, ENDPOINT_CHECK)

  const dispose = () => {
    clearInterval(stallCheck)
    clearInterval(endpointCheck)
    entries.forEach(stop)
    entries.clear()
  }

  input.signal.addEventListener("abort", dispose, { once: true })

  return {
    /** Keeps exactly one stream for each server in `servers`, starting missing ones and stopping the rest. */
    track(servers: ReadonlySet<ServerId>) {
      if (input.signal.aborted) return

      for (const [server, entry] of entries) {
        if (servers.has(server)) continue
        const generation = entry.generation
        stop(entry)
        entries.delete(server)
        input.disconnected(server, generation, "untracked")
      }

      for (const server of servers) {
        if (entries.has(server)) continue

        const entry: Entry = {
          generation: 0,
          attempt: 0,
          connected: false,
          activity: Date.now(),
          stalled: false,
          status: { state: "disconnected", since: Date.now() },
        }

        entries.set(server, entry)
        start(server, entry)
      }
    },
    /** The current generation, 0 when the server is not tracked. */
    generation: (server: ServerId) => entries.get(server)?.generation ?? 0,
    /** The current generation's connection once it delivered `server.connected`. */
    connection: (server: ServerId) => {
      const entry = entries.get(server)

      return entry?.connected ? entry.connection : undefined
    },
    status: (server: ServerId): Connection =>
      entries.get(server)?.status ?? { state: "disconnected", since: Date.now() },
    dispose,
  }
}
