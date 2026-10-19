import { createSignal, onCleanup, type Accessor } from "solid-js"
import { createKeyed, type IpcClient, type Live } from "../sdk"
import { merge, type ActivityLine } from "./activity"
import { newest, update } from "./agent"
import type { ExecutionSnapshot, Kurisu, RunId, RunSummary } from "./contract"

type Client = IpcClient<typeof Kurisu.spec>

// Snapshots kept for runs that are not selected, so selecting one shows its latest state at once.
const CACHE = 32

// `listRuns` pages to read when choosing the initial selection.
const PAGES = 64

/** The run this window shows, and how the selection changes. */
export interface RunTracker {
  /** The selected run's latest snapshot; undefined before any run exists or loads. */
  readonly run: Accessor<ExecutionSnapshot | undefined>
  /** The selected run's id. */
  readonly selected: Accessor<RunId | undefined>
  /**
   * Selects a run on purpose (a confirmed new submission, or the user's pick) and loads its snapshot if needed.
   *
   * @param run - The run to show.
   */
  select(run: RunId): void
  /** Selects the most recently created run (reading every page of `listRuns`), as on start. */
  follow(): void
}

/**
 * Tracks one explicitly selected run. When the coordinator becomes active it selects the most recently created run,
 * reading every page of `listRuns`, unless something is selected already; afterwards only `select` changes the
 * selection. Snapshots of the selected run apply in revision order; others are cached, never shown on their own. The
 * snapshot stays while the coordinator is away. Call it in setup.
 *
 * @param kurisu - The coordinator's Ipc.
 * @returns The tracker.
 */
export function trackRun(kurisu: Accessor<Live<Client>>): RunTracker {
  const [selected, setSelected] = createSignal<RunId>()
  const [current, setCurrent] = createSignal<ExecutionSnapshot>()
  const cache = new Map<RunId, ExecutionSnapshot>()

  const remember = (snapshot: ExecutionSnapshot) => {
    const known = cache.get(snapshot.run)

    if (known && known.revision > snapshot.revision) return
    cache.delete(snapshot.run)
    cache.set(snapshot.run, snapshot)

    if (cache.size > CACHE) cache.delete(cache.keys().next().value ?? snapshot.run)
  }

  const accept = (snapshot: ExecutionSnapshot) => {
    remember(snapshot)
    setCurrent((shown) => update(shown, selected(), snapshot))
  }

  const load = async (run: RunId, signal?: AbortSignal) => {
    const live = kurisu()

    if (live.status !== "active") return
    const reply = await live.value.getExecution({ run }, { signal })

    if (!signal?.aborted && reply.result === "available") accept(reply.snapshot)
  }

  const select = (run: RunId) => {
    setSelected(run)
    setCurrent(cache.get(run))
    void load(run).catch(() => undefined)
  }

  // The most recently created run, reading every page of `listRuns`.
  const latest = async (client: Client, signal?: AbortSignal) => {
    const runs: RunSummary[] = []
    let cursor: RunId | undefined

    for (let page = 0; page < PAGES; page++) {
      const reply = await client.listRuns(cursor ? { cursor } : {}, { signal })

      if (signal?.aborted || reply.result !== "available") return undefined
      runs.push(...reply.runs)

      if (!reply.next) break
      cursor = reply.next
    }

    return newest(runs)?.run
  }

  // Synchronises with main for each coordinator generation; the listener and the load end with it.
  createKeyed(kurisu, (client) => {
    const controller = new AbortController()

    onCleanup(() => controller.abort())
    client.on("executionChanged", accept)
    void (async () => {
      const shown = selected()

      if (shown) return load(shown, controller.signal)
      const run = await latest(client, controller.signal)

      // A run selected meanwhile (a submission confirmed while the list loaded) wins over the newest saved one.
      if (run && !selected()) select(run)
    })().catch(() => undefined)
  })

  const follow = () => {
    const live = kurisu()

    if (live.status !== "active") return
    void latest(live.value)
      .then((run) => {
        if (run && run !== selected()) select(run)
      })
      .catch(() => undefined)
  }

  return { run: current, selected, select, follow }
}

/**
 * The selected run's activity: its most recent history page when it is selected, then its live observations. Another
 * run's observations are ignored; selecting another run starts a new list. Call it in setup.
 *
 * @param kurisu - The coordinator's Ipc.
 * @param selected - The selected run.
 * @returns The lines, oldest first.
 */
export function trackActivity(
  kurisu: Accessor<Live<Client>>,
  selected: Accessor<RunId | undefined>,
): Accessor<readonly ActivityLine[]> {
  const [lines, setLines] = createSignal<readonly ActivityLine[]>([])

  // Live observations for each coordinator generation; the listener ends with it.
  createKeyed(kurisu, (client) => {
    client.on("observation", (observation) => {
      if (observation.association.run === selected()) setLines((current) => merge(current, [observation]))
    })
  })

  // Each selection starts from that run's recent history; a later answer for another run is dropped.
  createKeyed(selected, (run) => {
    const controller = new AbortController()

    onCleanup(() => controller.abort())
    setLines([])
    void (async () => {
      const live = kurisu()

      if (live.status !== "active") return
      const reply = await live.value.getActivity({ run }, { signal: controller.signal })

      if (!controller.signal.aborted && reply.result === "available")
        setLines((current) => merge(current, reply.page.items, "start"))
    })().catch(() => undefined)
  })

  return lines
}
