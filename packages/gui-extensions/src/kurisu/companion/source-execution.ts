import { card } from "../agent"
import type { ExecutionSnapshot, Observation } from "../contract"
import type { CompanionEvent } from "./events"

/**
 * Maps one of C's live observations to companion events (PROGRESS.md "Event interface"). Recovered history is never
 * mapped: it describes the past and must not move the character now. Ids keep each source's own identity, so a tool,
 * turn or request is only ever ended by its own observation.
 *
 * - `execution`: `started` starts a turn; `ended` ends it (`completed` is a success; an error also flashes `error`);
 *   `unknown` ends it without success, so the character never stays busy on a turn nobody can see any more.
 * - `commentary`: the turn's first output.
 * - `tool`: `called`/`progress` start the call; `succeeded`/`failed` end it (a failed end flashes `error`).
 * - `interaction`: `pending` waits for the user; any other status leaves the pending set, never as approval.
 * - `connection`, `recovery` and `report` change nothing visible.
 *
 * @param observation - A decoded observation.
 * @returns The events, in order; empty when nothing changes.
 */
export function fromObservation(observation: Observation): readonly CompanionEvent[] {
  if (observation.delivery !== "live") return []

  const turn = `${observation.source.server}:${observation.source.session}`

  switch (observation.kind) {
    case "execution":
      return execution(observation, turn)
    case "commentary":
      return [{ type: "FIRST_TOKEN", id: turn }]
    case "tool": {
      const id = `${observation.tool.server}:${observation.tool.session}:${observation.tool.call}`

      if (observation.phase === "called" || observation.phase === "progress") return [{ type: "TOOL_START", id }]

      return [{ type: "TOOL_END", id, ok: observation.phase === "succeeded" }]
    }

    case "interaction": {
      const id =
        observation.interaction.kind === "permission" ? observation.interaction.request : observation.interaction.form

      return observation.status.state === "pending"
        ? [{ type: "PERMISSION_REQUESTED", id }]
        : [{ type: "PERMISSION_RESOLVED", id }]
    }

    case "connection":
    case "recovery":
    case "report":
      return []
  }
}

type ExecutionObservation = Extract<Observation, { readonly kind: "execution" }>

const execution = (observation: ExecutionObservation, turn: string): readonly CompanionEvent[] => {
  switch (observation.change) {
    case "started":
      return [{ type: "GEN_START", id: turn }]
    case "suspended":
      return []
    case "unknown":
      return [{ type: "GEN_END", id: turn, ok: false }]
    case "ended": {
      const end: CompanionEvent = { type: "GEN_END", id: turn, ok: observation.end?.kind === "completed" }

      return observation.end?.kind === "error" ? [{ type: "ERROR" }, end] : [end]
    }
  }
}

// Statuses where KURISU holds submitted work that has not started executing yet.
const preparing = (status: string) => status === "preparing" || status === "queued" || status === "starting"

/**
 * Maps one of C's run snapshots to companion events. Observations only start once the native turn runs, so without
 * this the character would look idle while KURISU prepares the session and queues the submission (up to many
 * seconds). While a submitted run is preparing, queued or starting, a turn keyed by the run is in progress; any other
 * status ends it without success (success and errors come from the observations of the turn itself).
 *
 * @param snapshot - A run snapshot, as the execution owner emits it.
 * @returns One event.
 */
export function fromSnapshot(snapshot: ExecutionSnapshot): CompanionEvent {
  const id = `prep:${snapshot.run}`

  return snapshot.submission && preparing(card(snapshot).status)
    ? { type: "GEN_START", id }
    : { type: "GEN_END", id, ok: false }
}
