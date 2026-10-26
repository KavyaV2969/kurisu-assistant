import { createSignal, For, onCleanup } from "solid-js"
import { defaults } from "./config"
import { eventTypes, type CompanionEvent } from "./events"
import { createStateMachine } from "./machine"
import type { CharacterView } from "./states"
import { PlaceholderRenderer } from "./placeholder"
import type { CharacterRenderer } from "./renderer"

// Phase 1 dev harness (PHASE_PROMPTS.md): fire every event by hand and watch the placeholder follow the state machine.
// Thresholds are shortened so long_task, bored and sleeping can be reached in seconds.
const thresholds = { ...defaults, longTaskAfter: 5 }

// One example of each event; ids pair starts with ends (the last started id ends first).
const examples = (type: (typeof eventTypes)[number], ids: { gen: string; tool: string; ask: string }): CompanionEvent => {
  const sample: Readonly<Record<(typeof eventTypes)[number], CompanionEvent>> = {
    USER_INPUT: { type: "USER_INPUT" },
    LISTENING_START: { type: "LISTENING_START" },
    LISTENING_END: { type: "LISTENING_END" },
    GEN_START: { type: "GEN_START", id: ids.gen },
    FIRST_TOKEN: { type: "FIRST_TOKEN", id: ids.gen },
    GEN_END: { type: "GEN_END", id: ids.gen, ok: true },
    SPEAKING_START: { type: "SPEAKING_START" },
    SPEAKING_END: { type: "SPEAKING_END" },
    TOOL_START: { type: "TOOL_START", id: ids.tool },
    TOOL_END: { type: "TOOL_END", id: ids.tool, ok: true },
    PERMISSION_REQUESTED: { type: "PERMISSION_REQUESTED", id: ids.ask },
    PERMISSION_RESOLVED: { type: "PERMISSION_RESOLVED", id: ids.ask },
    ERROR: { type: "ERROR" },
    IDLE_TICK: { type: "IDLE_TICK", idleSeconds: 0, hour: new Date().getHours() },
    FULLSCREEN_ON: { type: "FULLSCREEN_ON" },
    FULLSCREEN_OFF: { type: "FULLSCREEN_OFF" },
    DND_ON: { type: "DND_ON" },
    DND_OFF: { type: "DND_OFF" },
    SYSTEM_STATS: { type: "SYSTEM_STATS", cpu: 20, memory: 40, battery: undefined },
    PRESENCE: { type: "PRESENCE", away: true },
    NOTICED: { type: "NOTICED" },
  }

  return sample[type]
}

const Harness = () => {
  const machine = createStateMachine(thresholds, Date.now())
  const [view, setView] = createSignal<CharacterView>(machine.view())
  const [log, setLog] = createSignal<readonly string[]>([])
  const [reduced, setReduced] = createSignal(false)
  let renderer: CharacterRenderer | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  // Schedules one tick at the next time-based change (short states ending, long tasks).
  const schedule = () => {
    if (timer !== undefined) clearTimeout(timer)
    const next = machine.nextChange()

    timer = next === undefined ? undefined : setTimeout(() => {
      machine.tick(Date.now())
      schedule()
    }, Math.max(0, next - Date.now()))
  }

  const stop = machine.subscribe((next) => {
    setView(next)
    renderer?.setState(next.state, next.overlays)
  })

  onCleanup(() => {
    stop()

    if (timer !== undefined) clearTimeout(timer)
  })

  const fire = (event: CompanionEvent) => {
    machine.dispatch(event, Date.now())
    setLog((current) => [JSON.stringify(event), ...current].slice(0, 12))
    schedule()
  }

  const button = "rounded border border-v2-border-border-base px-2 py-1 text-12-regular hover:bg-v2-background-bg-layer-02"

  return (
    <div class="flex gap-6 p-4 text-v2-text-text-base">
      <div class="flex w-48 flex-col items-center gap-3">
        <PlaceholderRenderer
          name="Example"
          controller={(next) => {
            renderer = next
          }}
        />
        <div class="text-12-regular">
          state <b>{view().state}</b>
          <br />
          overlays {view().overlays.join(", ") || "none"}
        </div>
        <label class="flex items-center gap-2 text-12-regular">
          <input
            type="checkbox"
            checked={reduced()}
            onChange={(event) => {
              setReduced(event.currentTarget.checked)
              renderer?.setReducedMotion(event.currentTarget.checked)
            }}
          />
          Reduce motion
        </label>
        <label class="flex w-full flex-col text-12-regular">
          Mouth
          <input type="range" min="0" max="100" value="0" onInput={(event) => renderer?.setMouth(Number(event.currentTarget.value) / 100)} />
        </label>
      </div>
      <div class="flex max-w-xl flex-col gap-3">
        <div class="flex flex-wrap gap-1">
          <For each={eventTypes}>
            {(type) => (
              <button type="button" class={button} onClick={() => fire(examples(type, { gen: "gen-1", tool: "tool-1", ask: "ask-1" }))}>
                {type}
              </button>
            )}
          </For>
        </div>
        <div class="flex flex-wrap gap-1">
          <button type="button" class={button} onClick={() => fire({ type: "GEN_END", id: "gen-1", ok: false })}>
            GEN_END (not ok)
          </button>
          <button type="button" class={button} onClick={() => fire({ type: "TOOL_END", id: "tool-1", ok: false })}>
            TOOL_END (failed)
          </button>
          <button type="button" class={button} onClick={() => fire({ type: "IDLE_TICK", idleSeconds: thresholds.boredAfter, hour: 12 })}>
            Idle: bored
          </button>
          <button type="button" class={button} onClick={() => fire({ type: "IDLE_TICK", idleSeconds: thresholds.sleepAfter, hour: 12 })}>
            Idle: sleeping
          </button>
          <button type="button" class={button} onClick={() => fire({ type: "IDLE_TICK", idleSeconds: 0, hour: 2 })}>
            Late night
          </button>
          <button
            type="button"
            class={button}
            onClick={() => fire({ type: "SYSTEM_STATS", cpu: 95, memory: 95, battery: { level: 8, charging: false } })}
          >
            Strained + low battery
          </button>
          <button type="button" class={button} onClick={() => fire({ type: "PRESENCE", away: false })}>
            PRESENCE (back)
          </button>
        </div>
        <ol class="font-mono text-11-regular text-v2-text-text-muted">
          <For each={log()}>{(item) => <li>{item}</li>}</For>
        </ol>
      </div>
    </div>
  )
}

export default {
  title: "Extensions/Kurisu/Companion",
  id: "extensions-kurisu-companion",
  parameters: {
    docs: {
      description: {
        component: "Phase 1 harness: the companion state machine driving the placeholder renderer. Every event has a button.",
      },
    },
  },
}

/** Fire events and watch the state, overlays and auto-return. */
export const StateMachine = { render: () => <Harness /> }
