import type { Observation } from "./contract"

/**
 * The live activity list: what the agent is doing, as C observes it, one line per tool call, agent message, request
 * or execution change. A line updates in place as its subject progresses ("› shell" becomes "✓ shell"), so the list
 * reads like a terminal transcript, never like a chat of status changes. Lines are facts from the coordinator; the
 * agent's own words keep their label.
 */

/**
 * One activity line.
 * - `tool`: a tool call; `phase` running, done or failed, `output` its first output line when done.
 * - `agent`: the agent's user-facing commentary (its words, not a result).
 * - `request`: a permission, question or form; `pending` until it leaves the pending set.
 * - `run`: the native busy period started, paused, ended or became unknown.
 * - `connection`: KURISU's connection to the server changed.
 */
export type ActivityLine =
  | {
      readonly kind: "tool"
      readonly key: string
      readonly at: number
      readonly name: string
      readonly phase: "running" | "done" | "failed"
      readonly summary: string | undefined
      readonly output: string | undefined
      readonly error: string | undefined
    }
  | { readonly kind: "agent"; readonly key: string; readonly at: number; readonly text: string; readonly final: boolean }
  | {
      readonly kind: "request"
      readonly key: string
      readonly at: number
      readonly request: "permission" | "question" | "form"
      readonly summary: string
      readonly pending: boolean
    }
  | {
      readonly kind: "run"
      readonly key: string
      readonly at: number
      readonly change: "started" | "suspended" | "ended" | "unknown"
      readonly end: string | undefined
    }
  | { readonly kind: "connection"; readonly key: string; readonly at: number; readonly change: string }

// How a native tool phase reads in the list.
const phases = { called: "running", progress: "running", succeeded: "done", failed: "failed" } as const

/** Lines kept per run; older ones are dropped, so the list never grows without bound. */
export const limit = 60

const firstLine = (text: string | undefined) => {
  const line = text?.split(/\r?\n/).find((item) => item.trim() !== "")?.trim()

  return line && line.length > 120 ? `${line.slice(0, 117)}…` : line
}

/**
 * The line an observation contributes, or undefined for observations that are not activity (reports, recovery
 * notices).
 *
 * @param observation - A live or recovered observation.
 * @returns The line.
 */
export function line(observation: Observation): ActivityLine | undefined {
  const at = observation.at

  if (observation.kind === "tool")
    return {
      kind: "tool",
      key: JSON.stringify([
        "tool",
        observation.tool.server,
        observation.tool.session,
        observation.tool.message,
        observation.tool.call,
      ]),
      at,
      name: observation.name,
      phase: phases[observation.phase],
      summary: firstLine(
        observation.summary && `${observation.summary.text}${observation.summary.complete ? "" : "…"}`,
      ),
      output: observation.phase === "succeeded" ? firstLine(observation.content?.text) : undefined,
      error: observation.error?.message,
    }

  if (observation.kind === "commentary")
    return {
      kind: "agent",
      key: JSON.stringify([
        "agent",
        observation.source.server,
        observation.source.session,
        observation.message,
        observation.ordinal,
      ]),
      at,
      text: observation.content.text,
      final: observation.phase === "final",
    }

  if (observation.kind === "interaction") {
    const id =
      observation.interaction.kind === "permission" ? observation.interaction.request : observation.interaction.form

    return {
      kind: "request",
      key: JSON.stringify([
        "request",
        observation.source.server,
        observation.source.session,
        observation.interaction.kind,
        id,
      ]),
      at,
      request: observation.interaction.kind,
      summary: observation.summary.text,
      pending: observation.status.state === "pending",
    }
  }

  if (observation.kind === "execution")
    return { kind: "run", key: observation.id, at, change: observation.change, end: observation.end?.kind }

  if (observation.kind === "connection") return { kind: "connection", key: observation.id, at, change: observation.change }

  return undefined
}

/**
 * Adds observations to the list. A line with the same key is replaced where it stands; a new one goes at the end
 * (live) or the start (older history). Only the newest `limit` lines are kept.
 *
 * @param lines - The current list, oldest first.
 * @param observations - Observations to add, oldest first.
 * @param where - `end` for live observations, `start` for an older history page.
 * @returns The new list.
 */
export function merge(
  lines: readonly ActivityLine[],
  observations: readonly Observation[],
  where: "end" | "start" = "end",
): readonly ActivityLine[] {
  const next = [...lines]
  const added: ActivityLine[] = []

  for (const observation of observations) {
    const item = line(observation)

    if (!item) continue
    const at = next.findIndex((existing) => existing.key === item.key)

    // History never overwrites a line live observation already advanced.
    if (at >= 0 && where === "end") next[at] = item
    else if (at < 0) {
      const pending = added.findIndex((existing) => existing.key === item.key)

      if (pending >= 0) added[pending] = item
      else added.push(item)
    }
  }

  const merged = where === "end" ? [...next, ...added] : [...added, ...next]

  return merged.length > limit ? merged.slice(merged.length - limit) : merged
}
