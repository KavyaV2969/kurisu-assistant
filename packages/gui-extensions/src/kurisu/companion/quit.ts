/** What the user chose when work was still running at Quit. */
export type QuitChoice = "keep" | "stop" | "cancel"

/** The background service as Quit sees it; absent where this app does not own its service (development). */
export interface QuitService {
  /** Whether any session is working; undefined when the service could not say. */
  busy(): Promise<boolean | undefined>
  /** Ends any running work, so nothing is left for the service to continue at its next start. */
  end(): Promise<void>
  /** Stops the service process. */
  stop(): Promise<void>
}

/** What `quitCompanion` needs. */
export interface QuitInput {
  readonly service?: QuitService
  /** Whether this window already knows of work in progress, so no question to the service can hide it. */
  readonly working: boolean
  /**
   * Asks what to do with the running work.
   *
   * @returns The user's choice.
   */
  ask(): Promise<QuitChoice>
  /**
   * Quits the app.
   *
   * @param last - Runs once every window has closed, before the process exits.
   */
  quit(last?: () => Promise<void>): void
  /** Reports work or a service that would not stop; the app still quits. */
  failed(): void
}

/**
 * Quit (SPEC.md §2.1). The service outlives the app so running work can finish, so it must not also outlive the app when
 * nothing is running: idle, it stops with the app. With work running the user decides. When the service cannot say, it is
 * left running: a process left behind is recoverable, work killed without asking is not.
 *
 * The process stops last, once the windows have closed: an open window that loses the service starts a new one.
 *
 * @param input - The service, the question and the quit itself.
 */
export async function quitCompanion(input: QuitInput): Promise<void> {
  const service = input.service

  if (!service) return input.quit()

  const busy = input.working || (await service.busy().catch(() => undefined))

  if (busy === undefined) return input.quit()

  const choice = busy ? await input.ask() : "stop"

  if (choice === "cancel") return

  if (choice === "keep") return input.quit()

  await service.end().catch(() => input.failed())
  input.quit(() => service.stop().catch(() => input.failed()))
}

/**
 * A quit nobody could be asked about, such as closing the last window: the windows are already gone, so the service
 * stops only when it says nothing is working.
 *
 * @param service - The service.
 */
export async function stopIfIdle(service: QuitService): Promise<void> {
  if ((await service.busy().catch(() => undefined)) === false) await service.stop()
}
