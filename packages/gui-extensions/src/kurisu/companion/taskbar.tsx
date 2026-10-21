import type { Accessor } from "solid-js"
import { createSignal, onCleanup, Show } from "solid-js"
import type { IpcClient, Live } from "../../sdk/core"
import { createKeyed } from "../../sdk/reactive"
import type { ExecutionSnapshot } from "../contract"
import type { CompanionView, KurisuCompanion } from "./contract"
import { Peek } from "./peek"
import { PlaceholderRenderer } from "./placeholder"
import type { CharacterRenderer, HitArea } from "./renderer"

type Client = IpcClient<typeof KurisuCompanion.spec>

/** How long the pointer rests on the character before the peek card opens, ms. */
const peekDelay = 300

const inside = (area: HitArea, x: number, y: number) =>
  area.width > 0 && x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height

// The character sits in the window's corner next to the taskbar; the peek card opens away from the taskbar.
const layout: Readonly<Record<CompanionView["edge"], string>> = {
  bottom: "flex-col justify-end items-end",
  right: "flex-col justify-end items-end",
  left: "flex-col justify-end items-start",
  top: "flex-col-reverse justify-end items-end",
}

/**
 * The taskbar companion surface (SPEC.md §3.1): the character, driven by main's state machine through the companion
 * Ipc. The window ignores clicks except over the character: the pointer is tracked through forwarded mouse moves and
 * main is told when it enters or leaves `getHitArea()`. Resting on the character opens the peek card; right-click opens
 * main's menu; a click acknowledges the character and summons the command bar (the quick bubble arrives in Phase 4).
 */
export default function Taskbar(props: {
  companion: Accessor<Live<Client>>
  name: string
  run: Accessor<ExecutionSnapshot | undefined>
}) {
  let renderer: CharacterRenderer | undefined
  let character: HTMLDivElement | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const [over, setOver] = createSignal(false)
  const [peeking, setPeeking] = createSignal(false)

  const client = () => {
    const live = props.companion()

    return live.status === "active" ? live.value : undefined
  }

  const view = () => client()?.state()

  const hover = (next: boolean) => {
    if (next === over()) return
    setOver(next)
    clearTimeout(timer)
    timer = next ? setTimeout(() => setPeeking(true), peekDelay) : undefined

    if (!next) setPeeking(false)
    void client()
      ?.pointer(next)
      .catch(() => undefined)
  }

  // The hit area is relative to the renderer's own element, so the pointer is measured against that element too.
  const track = (event: MouseEvent) => {
    if (!renderer || !character) return
    const bounds = character.getBoundingClientRect()
    hover(inside(renderer.getHitArea(), event.clientX - bounds.left, event.clientY - bounds.top))
  }

  // Keep the renderer in step with main's view; it owns no state of its own. The client may update its state in place,
  // so the key reads the fields and changes with each published revision.
  const snapshot = () => {
    const current = view()

    return current && { state: current.state, overlays: [...current.overlays], revision: current.revision }
  }

  createKeyed(snapshot, (current) => renderer?.setState(current.state, current.overlays), {
    equals: (previous, next) => previous.revision === next.revision,
  })

  // Reduced motion follows the system setting until the settings phase adds an override.
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
  const syncMotion = () => renderer?.setReducedMotion(motion.matches)
  const leave = () => hover(false)
  motion.addEventListener("change", syncMotion)
  document.addEventListener("mousemove", track)
  document.addEventListener("mouseleave", leave)

  onCleanup(() => {
    clearTimeout(timer)
    motion.removeEventListener("change", syncMotion)
    document.removeEventListener("mousemove", track)
    document.removeEventListener("mouseleave", leave)
  })

  return (
    <div
      class={`flex h-screen w-screen gap-2 p-1 select-none ${layout[view()?.edge ?? "bottom"]}`}
      data-component="companion-taskbar"
      data-revision={view()?.revision ?? "none"}
      data-status={props.companion().status}
    >
      <Show when={peeking() && view()?.state !== "hidden" ? view() : undefined}>
        {(current) => <Peek name={props.name} view={current()} run={props.run()} />}
      </Show>
      <div
        ref={character}
        onContextMenu={(event) => {
          event.preventDefault()
          setPeeking(false)
          void client()
            ?.menu()
            .catch(() => undefined)
        }}
        onClick={() => {
          // Acknowledges the character, and summons the command bar until the quick bubble (Phase 4) exists.
          const current = client()

          void current?.input({ type: "NOTICED" }).catch(() => undefined)
          void current?.summon().catch(() => undefined)
        }}
      >
        <PlaceholderRenderer
          name={props.name}
          state={view()?.state}
          controller={(next) => {
            renderer = next
            syncMotion()
            const current = view()

            if (current) next.setState(current.state, current.overlays)
          }}
        />
      </div>
    </div>
  )
}
