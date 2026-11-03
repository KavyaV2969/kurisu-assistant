import type { Accessor } from "solid-js"
import { createSignal, onCleanup, Show } from "solid-js"
import type { IpcClient, Live } from "../../sdk/core"
import { createKeyed } from "../../sdk/reactive"
import type { ExecutionSnapshot } from "../contract"
import type { Chat } from "../chat"
import { Portrait } from "../portrait"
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
 * main's menu; a click acknowledges the character and opens the command bar beside it, the primary way in. Alt+drag
 * moves the character anywhere on screen and the spot is kept.
 */
export default function Taskbar(props: {
  companion: Accessor<Live<Client>>
  name: string
  chat: Chat
  run: Accessor<ExecutionSnapshot | undefined>
}) {
  let renderer: CharacterRenderer | undefined
  let character: HTMLDivElement | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const [over, setOver] = createSignal(false)
  const [peeking, setPeeking] = createSignal(false)
  // A fixed grab point inside the window; main samples the native cursor to avoid moving-window screen coordinates.
  let drag: { readonly dx: number; readonly dy: number; readonly pointer: number; moved: boolean } | undefined
  // A move waiting for the next frame, so a fast drag sends at most one position per frame.
  let frame: number | undefined
  // The click that ends a drag is not a summon.
  let suppressClick = false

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

  const flush = () => {
    frame = undefined
    const current = drag

    if (current)
      void client()
        ?.move({ x: current.dx, y: current.dy })
        .catch(() => undefined)
  }

  // Alt+press on the character picks it up; the pointer is captured so a fast drag never slips off the window.
  const grab = (event: PointerEvent) => {
    if (!event.altKey || event.button !== 0 || !character) return
    event.preventDefault()
    character.setPointerCapture(event.pointerId)
    drag = {
      dx: event.clientX,
      dy: event.clientY,
      pointer: event.pointerId,
      moved: false,
    }
    setPeeking(false)
    renderer?.setGrabbed(true)
  }

  const carry = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return
    drag.moved = true
    frame ??= requestAnimationFrame(flush)
  }

  const drop = (event: PointerEvent) => {
    const current = drag

    if (!current || event.pointerId !== current.pointer) return
    drag = undefined
    renderer?.setGrabbed(false)

    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined

    if (!current.moved) return
    // A drop is a move, not a click: the click that follows must not open the command bar.
    suppressClick = true
    void client()
      ?.moved({ x: current.dx, y: current.dy })
      .catch(() => undefined)
  }

  // The hit area is relative to the renderer's own element, so the pointer is measured against that element too.
  const track = (event: MouseEvent) => {
    if (drag) return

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

  // Reduced motion: the companion setting, or the system's when it says "system".
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)")

  const reduced = () => {
    const setting = view()?.settings.motion ?? "system"

    return setting === "system" ? motion.matches : setting === "reduce"
  }

  const syncMotion = () => renderer?.setReducedMotion(reduced())

  createKeyed(
    () => view()?.settings.motion,
    () => syncMotion(),
  )

  const leave = () => {
    if (!drag) hover(false)
  }

  motion.addEventListener("change", syncMotion)
  document.addEventListener("mousemove", track)
  document.addEventListener("mouseleave", leave)

  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame)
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
        class="touch-none"
        title={props.name}
        onPointerDown={grab}
        onPointerMove={carry}
        onPointerUp={drop}
        onPointerCancel={drop}
        onContextMenu={(event) => {
          event.preventDefault()
          setPeeking(false)
          void client()
            ?.menu()
            .catch(() => undefined)
        }}
        onClick={(event) => {
          if (suppressClick || event.altKey) {
            suppressClick = false

            return
          }

          // Acknowledges the character and opens the command bar beside it: the primary way in.
          const current = client()

          void current?.input({ type: "NOTICED" }).catch(() => undefined)
          void current?.summon().catch(() => undefined)
        }}
      >
        <PlaceholderRenderer
          name={props.name}
          state={view()?.state}
          grow={view()?.edge === "left" ? "right" : "left"}
          portrait={(expression) => (
            <Portrait
              pack={props.chat.pack()}
              expression={expression()}
              size="taskbar"
              name={props.name}
              label={props.name}
              asset={props.chat.asset}
              failed={props.chat.failed}
              ensure={props.chat.ensureAsset}
              onFailed={props.chat.failAsset}
            />
          )}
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
