import { Schema } from "effect"
import type { QuitService } from "./quit"

const ActiveSessions = Schema.Struct({ data: Schema.Record(Schema.String, Schema.Unknown) })

/** How long one question to the service may take, ms. */
const requestTimeout = 2000

/** How often to look for interrupted work to settle before stopping the service, ms. */
const settleInterval = 100

/** How many times to look before stopping the service anyway. */
const settleAttempts = 30

/** What `createQuitService` needs. */
export interface QuitServiceInput {
  /** The service's address and headers, once it is known. */
  endpoint(): { readonly url: string; readonly headers: Readonly<Record<string, string>> } | undefined
  /** Stops the service process. */
  stop(): Promise<void>
  readonly fetch?: typeof fetch
}

/**
 * The background service for Quit, from its own list of active sessions, so work outside KURISU's tasks counts too.
 * `end` comes before `stop`: a service that dies mid-turn tells the session to continue when it next starts, so stopping
 * the process alone would only postpone the work, running it unseen at the next launch.
 *
 * @param input - The endpoint and how to stop the process.
 * @returns The service.
 */
export function createQuitService(input: QuitServiceInput): QuitService {
  const request = input.fetch ?? fetch

  const active = async (): Promise<readonly string[] | undefined> => {
    const endpoint = input.endpoint()

    if (!endpoint) return undefined

    const response = await request(new URL("/api/session/active", endpoint.url), {
      headers: endpoint.headers,
      signal: AbortSignal.timeout(requestTimeout),
    })

    if (!response.ok) return undefined

    return Object.keys(Schema.decodeUnknownSync(ActiveSessions)(await response.json()).data)
  }

  const interrupt = async (sessions: readonly string[]) => {
    const endpoint = input.endpoint()

    if (!endpoint) return

    await Promise.allSettled(
      sessions.map((session) =>
        request(new URL(`/api/session/${encodeURIComponent(session)}/interrupt?resume=false`, endpoint.url), {
          method: "POST",
          headers: endpoint.headers,
          signal: AbortSignal.timeout(requestTimeout),
        }),
      ),
    )
  }

  const settled = async () => {
    for (let attempt = 0; attempt < settleAttempts; attempt++) {
      const remaining = await active().catch(() => undefined)

      if (remaining?.length === 0) return true
      await new Promise((resolve) => setTimeout(resolve, settleInterval))
    }

    return false
  }

  return {
    busy: async () => {
      const sessions = await active()

      return sessions && sessions.length > 0
    },
    end: async () => {
      const sessions = (await active().catch(() => undefined)) ?? []

      if (sessions.length === 0) return
      await interrupt(sessions)

      if (!(await settled())) throw new Error("work was still active")
    },
    stop: input.stop,
  }
}
