import { createSignal, type Accessor } from "solid-js"
import type { Blips } from "./audio/blips"
import type { ExecutionSnapshot } from "./contract"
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
 * @param run - The tracked run (see `trackRun`).
 * @returns The state.
 */
export function createWindowState(blips: Blips, run: Accessor<ExecutionSnapshot | undefined>): WindowState {
  const [chosen, setChosen] = createSignal<Mode>()
  const [draft, setDraft] = createSignal("")

  return { blips, run, draft, setDraft: (text) => setDraft(text), chosen, choose: (mode) => setChosen(mode) }
}
