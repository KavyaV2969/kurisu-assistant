import type { Windows } from "../../sdk/main"
import type { CharacterPresentation, CharacterPresentationTarget } from "../contract"

type MutablePresentation = {
  generation: number
  owner?: string
  conversation?: string
}

/**
 * The one main-owned foreground presentation target. It records the calling window itself, so a renderer view id is a
 * display identity, never window authority. Every window may show readable dialogue; only the owner starts fresh
 * reveal cues or sound.
 */
export function createPresentation(input: {
  readonly windows: Windows
  readonly changed: (value: CharacterPresentation) => void
  readonly visible?: (visible: boolean) => void
}) {
  let generation = 0
  let owner: { readonly view: string; readonly window: number; readonly conversation?: string } | undefined

  const value = (): CharacterPresentation => {
    const result: MutablePresentation = { generation }

    if (owner) {
      result.owner = owner.view

      if (owner.conversation) result.conversation = owner.conversation
    }

    return result
  }

  const publish = () => {
    generation += 1
    input.changed(value())
  }

  const release = (view?: string, window?: number) => {
    if (!owner) return value()

    if (view !== undefined && owner.view !== view) return value()

    if (window !== undefined && owner.window !== window) return value()
    owner = undefined
    input.visible?.(false)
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
      owner = { view: target.view, window, conversation: target.conversation }
      input.visible?.(true)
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
