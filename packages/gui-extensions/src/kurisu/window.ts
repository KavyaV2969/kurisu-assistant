import { createSignal, type Accessor } from "solid-js"
import type { ActivityLine } from "./activity"
import type { Blips } from "./audio/blips"
import type { ExecutionSnapshot, RunId } from "./contract"
import type { Mode } from "./model"

/**
 * State one window's KURISU views share: the panel and the Home dialog show the same mode and run, and use one sound
 * owner.
 * Create it in setup, so it lives and ends with the extension instance.
 */
export interface WindowState {
  /** The window's blip player. */
  readonly blips: Blips
  /** The run shown, from C's snapshots; undefined before any run exists. */
  readonly run: Accessor<ExecutionSnapshot | undefined>
  /** The shown run's activity lines, oldest first. */
  readonly activity: Accessor<readonly ActivityLine[]>
  /**
   * Shows a run on purpose: after a confirmed submission, or when the user picks one.
   *
   * @param run - The run to show.
   */
  select(run: RunId): void
  /** Shows the most recently created run (the summonable companion does this each time it is summoned). */
  follow(): void
  /** Whether this window shows the newest task (the default) rather than one the user picked. */
  readonly following: Accessor<boolean>
  /**
   * Shows a task the user picked and stops following the newest.
   *
   * @param run - The picked run.
   */
  pick(run: RunId): void
  /** Follows the newest task again and shows it. */
  followNewest(): void
  /** The last stop action and the submission it targeted, kept across views so a retry reuses its key. */
  readonly stop: { current: { readonly submission: string; readonly key: string } | undefined }
  /** The unsent input, kept while views open and close (Home dialog, panel) and never sent on its own. */
  readonly draft: Accessor<string>
  /**
   * Replaces the unsent input.
   *
   * @param text - The new draft.
   */
  setDraft(text: string): void
  /** The mode chosen in this window since main was last read; undefined until the user picks one. */
  readonly chosen: Accessor<Mode | undefined>
  /**
   * Records the mode chosen in this window, or clears it so views show main's value again.
   *
   * @param mode - The chosen mode, or undefined.
   */
  choose(mode: Mode | undefined): void
}

/**
 * Creates the shared window state.
 *
 * @param blips - The window's blip player.
 * @param runs - The run tracker (see `trackRun`).
 * @param activity - The shown run's activity (see `trackActivity`).
 * @returns The state.
 */
export function createWindowState(
  blips: Blips,
  runs: { readonly run: Accessor<ExecutionSnapshot | undefined>; select(run: RunId): void; follow(): void },
  activity: Accessor<readonly ActivityLine[]>,
): WindowState {
  const [chosen, setChosen] = createSignal<Mode>()
  const [draft, setDraft] = createSignal("")
  const [following, setFollowing] = createSignal(true)

  return {
    blips,
    run: runs.run,
    activity,
    select: (run) => runs.select(run),
    follow: () => runs.follow(),
    following,
    pick(run) {
      setFollowing(false)
      runs.select(run)
    },
    followNewest() {
      setFollowing(true)
      runs.follow()
    },
    stop: { current: undefined },
    draft,
    setDraft: (text) => setDraft(text),
    chosen,
    choose: (mode) => setChosen(mode),
  }
}
