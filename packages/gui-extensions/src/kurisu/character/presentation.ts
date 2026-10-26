import type { Windows } from "../../sdk/main"
import type { CharacterPresentation, CharacterPresentationTarget } from "../contract"

type Owner = {
  readonly view: string
  readonly window: number
  readonly mode: "chat" | "agent"
  readonly conversation?: string
  readonly run?: CharacterPresentationTarget["run"]
  readonly submission?: CharacterPresentationTarget["submission"]
}

type MutablePresentation = {
  generation: number
  owner: string
  mode: "chat" | "agent"
  conversation?: string
  run?: CharacterPresentationTarget["run"]
  submission?: CharacterPresentationTarget["submission"]
}

/**
 * The one main-owned foreground presentation target. It records the calling window itself, so a renderer view id is a
 * display identity, never window authority. Every window may show readable dialogue; only the owner starts fresh
 * reveal cues or sound, and the typed target decides which exact Agent work may narrate.
 */
export function createPresentation(input: {
  readonly windows: Windows
  readonly changed: (value: CharacterPresentation) => void
  readonly visible?: (value: CharacterPresentation | undefined) => void
}) {
  let generation = 0
  let owner: Owner | undefined

  const value = (): CharacterPresentation => {
    if (!owner) return { generation }

    const result: MutablePresentation = { generation, owner: owner.view, mode: owner.mode }

    if (owner.conversation !== undefined) result.conversation = owner.conversation

    if (owner.run !== undefined) result.run = owner.run

    if (owner.submission !== undefined) result.submission = owner.submission

    return result
  }

  const publish = () => {
    generation += 1
    const next = value()
    input.changed(next)
    input.visible?.(owner ? next : undefined)
  }

  const release = (view?: string, window?: number) => {
    if (!owner) return value()

    if (view !== undefined && owner.view !== view) return value()

    if (window !== undefined && owner.window !== window) return value()
    owner = undefined
    publish()

    return value()
  }

  input.windows.on("close", (window) => {
    if (owner?.window === window.id) release(undefined, window.id)
  })

  return {
    value,
    /** Claims foreground presentation for the calling window, or withdraws that view's claim. */
    claim(target: CharacterPresentationTarget, window: number) {
      if (!target.visible) return release(target.view, window)

      // The newest visible claim wins; an older window never keeps presentation implicitly.
      owner = {
        view: target.view,
        window,
        mode: target.mode,
        conversation: target.conversation,
        run: target.run,
        submission: target.submission,
      }
      publish()

      return value()
    },
    /** Withdraws the calling view's claim if it still owns presentation. */
    release,
    /** Hiding or closing the owning window clears ownership. */
    hidden(window: number) {
      if (owner?.window === window) release(undefined, window)
    },
    visible: () => owner !== undefined,
    owns: (view: string) => owner?.view === view,
  }
}
