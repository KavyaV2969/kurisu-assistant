import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { createKeyed, type IpcClient, type Live } from "../sdk"
import { card, type RunStatus } from "./agent"
import type { ExecutionSnapshot, Kurisu, RunId, RunSummary } from "./contract"

type Client = IpcClient<typeof Kurisu.spec>

/** How many recent tasks the picker lists. */
const RECENT = 12

/**
 * One task as the picker lists it. C's run summaries carry no instruction text, so a task is named by when it was
 * created, its project folder and its current status.
 */
export interface TaskEntry {
  readonly run: RunId
  /** When the run was created, epoch ms. */
  readonly created: number
  /** The run's status from its latest snapshot; undefined until one is read. */
  readonly status: RunStatus | undefined
  /** The run's workspace path; undefined until a snapshot is read. */
  readonly workspace: string | undefined
}

const fromSnapshot = (entry: TaskEntry, snapshot: ExecutionSnapshot): TaskEntry => ({
  ...entry,
  status: card(snapshot).status,
  workspace: snapshot.requested.workspace,
})

/**
 * Orders tasks newest first and keeps the most recent ones.
 *
 * @param entries - The tasks.
 * @param limit - How many to keep.
 * @returns The ordered, bounded list.
 */
export function recent(entries: readonly TaskEntry[], limit = RECENT): readonly TaskEntry[] {
  return [...entries].sort((a, b) => b.created - a.created).slice(0, limit)
}

/**
 * Updates the list from a snapshot: an existing task gets its new status; a task created after the list loaded is
 * added (its summary comes from the snapshot). The list must hold every saved task, not only the recent ones: main
 * reports saved tasks again when it starts, and one missing here would be taken for new and shown with today's time.
 *
 * @param entries - All known tasks.
 * @param snapshot - A run snapshot.
 * @returns The new list.
 */
export function withSnapshot(entries: readonly TaskEntry[], snapshot: ExecutionSnapshot): readonly TaskEntry[] {
  const known = entries.find((entry) => entry.run === snapshot.run)

  if (known) return entries.map((entry) => (entry === known ? fromSnapshot(entry, snapshot) : entry))

  // A task new since the list loaded: its first snapshot's time stands in for its creation time.
  const added: TaskEntry = { run: snapshot.run, created: snapshot.at, status: undefined, workspace: undefined }

  return recent([...entries, fromSnapshot(added, snapshot)], entries.length + 1)
}

/**
 * Combines the saved tasks with what snapshots have already told this window. The saved creation times win, since a
 * snapshot's time only stands in for one; a task the saved list lacks was created while it loaded.
 *
 * @param saved - The tasks from `listRuns`.
 * @param current - The tasks known so far.
 * @returns All known tasks.
 */
export function withSaved(saved: readonly TaskEntry[], current: readonly TaskEntry[]): readonly TaskEntry[] {
  const known = new Map(current.map((entry) => [entry.run, entry]))
  const listed = new Set(saved.map((entry) => entry.run))

  return [
    ...saved.map((entry) => {
      const seen = known.get(entry.run)

      return seen ? { ...seen, created: entry.created } : entry
    }),
    ...current.filter((entry) => !listed.has(entry.run)),
  ]
}

/**
 * The recent tasks for the picker: the newest runs from `listRuns`, their status from their snapshots, kept current by
 * `executionChanged`. `listRuns` pages oldest first, so all of it is read to reach the newest. Call it in setup or a
 * component.
 *
 * @param kurisu - The coordinator's Ipc.
 * @returns The tasks, newest first.
 */
export function trackTasks(kurisu: Accessor<Live<Client>>): Accessor<readonly TaskEntry[]> {
  const [tasks, setTasks] = createSignal<readonly TaskEntry[]>([])

  createKeyed(kurisu, (client) => {
    const controller = new AbortController()

    onCleanup(() => controller.abort())
    client.on("executionChanged", (snapshot) => setTasks((current) => withSnapshot(current, snapshot)))
    void (async () => {
      const runs: RunSummary[] = []
      let cursor: RunId | undefined

      do {
        const reply = await client.listRuns(cursor ? { cursor } : {}, { signal: controller.signal })

        if (controller.signal.aborted || reply.result !== "available") return
        runs.push(...reply.runs)
        cursor = reply.next
      } while (cursor)

      const saved = runs.map((summary) => ({
        run: summary.run,
        created: summary.created,
        status: undefined,
        workspace: undefined,
      }))

      setTasks((current) => withSaved(saved, current))

      for (const entry of recent(tasks())) {
        const reply = await client.getExecution({ run: entry.run }, { signal: controller.signal })

        if (controller.signal.aborted) return

        if (reply.result === "available") setTasks((current) => withSnapshot(current, reply.snapshot))
      }
    })().catch(() => undefined)
  })

  return createMemo(() => recent(tasks()))
}
