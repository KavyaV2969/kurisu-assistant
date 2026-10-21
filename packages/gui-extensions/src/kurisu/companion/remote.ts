import { createMemo, createSignal, type Accessor } from "solid-js"
import type { IpcClient, Live, Persisted } from "../../sdk/core"
import { card, sameRunConfiguration, type Pending, type RunCard } from "../agent"
import type { AgentPreferences } from "../contract"
import type { Submitter, Sent } from "../submit"
import type { Target } from "../task"
import type { WindowState } from "../window"
import type { KurisuCompanion } from "./contract"

type Companion = IpcClient<typeof KurisuCompanion.spec>

/** What a remote submitter needs from the companion window. */
export interface RemoteInput {
  readonly companion: Accessor<Live<Companion>>
  readonly shared: WindowState
  /** Main's saved target for future sends. */
  readonly preferences: Accessor<AgentPreferences | null | undefined>
  /** The persisted unconfirmed submission, the same global store every window reads. */
  readonly pending: Persisted<{ readonly submission: Pending | null }, { readonly submission: Pending | null }>
  readonly signal: AbortSignal
  t(key: string): string
}

/**
 * A `Submitter` for companion windows, which have no app shell and so no server or project to build a new task from.
 * It sends through main to the last focused app window, whose own submitter makes the request (one path from input to
 * C's `submit`), with the task chosen here; the configuration it shows is the one that window reported.
 *
 * @param input - Its dependencies.
 * @returns The submitter.
 */
export function createRemoteSubmitter(input: RemoteInput): Submitter {
  const [choice, setChoice] = createSignal<{ target: Target; revision: number }>()
  const setTarget = (target: Target) => setChoice({ target, revision: input.preferences()?.revision ?? 0 })

  const client = () => {
    const live = input.companion()

    return live.status === "active" ? live.value : undefined
  }

  // The previous card is passed on so unchanged rows keep their identity (see `card`).
  const shown = createMemo((previous: RunCard | undefined) => {
    const snapshot = input.shared.run()

    return snapshot ? card(snapshot, previous) : undefined
  }, undefined)

  const pending = () => input.pending.value.submission ?? undefined
  const configuration = () => client()?.state()?.configuration ?? { state: "loading" as const }

  const target = (): Target => {
    const resolved = configuration()
    const previous = shown()

    if (previous && resolved.state === "ready" && !sameRunConfiguration(previous.configuration, resolved.configuration))
      return "new"

    return choice()?.revision === (input.preferences()?.revision ?? 0)
      ? (choice()?.target ?? "continue")
      : (input.preferences()?.target ?? "continue")
  }

  const send = async (
    text: string,
    choice: { readonly target: Target; readonly run: RunCard["run"] | undefined },
  ): Promise<Sent> => {
    const current = client()

    if (!current) return { message: input.t("connection.unavailable"), run: undefined }

    try {
      const reply = await current.submit({ text, target: choice.target, run: choice.run }, { signal: input.signal })

      if (reply.run) {
        input.shared.select(reply.run)
        setChoice(undefined)
      }

      return { message: reply.message ?? undefined, run: reply.run ?? undefined }
    } catch {
      return { message: input.signal.aborted ? undefined : input.t("companion.launcher.noAnswer"), run: undefined }
    }
  }

  return {
    configuration,
    shown,
    target,
    setTarget: (next) => setTarget(next),
    pending,
    send,
    submit: async (text) => (await send(text, { target: target(), run: shown()?.run })).message,
    // The same text repeats the unconfirmed request exactly in the app window (see `plan`).
    retry: async () => {
      const current = pending()

      return current ? (await send(current.text, { target: target(), run: shown()?.run })).message : undefined
    },
    discard: () => input.pending.set({ submission: null }),
  }
}
