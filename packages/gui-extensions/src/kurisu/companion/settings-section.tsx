import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Switch } from "@opencode/ui/switch"
import { Option, Schema } from "effect"
import type { JSX } from "solid-js"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { useExtension } from "../../sdk/solid"
import type definition from "../index"
import { Thresholds } from "./config"
import { acceleratorFrom, readable } from "./shortcut"

const decodeThresholds = Schema.decodeUnknownOption(Thresholds)

// The threshold fields settings edit, with the unit each is shown in and its factor to the stored unit.
const fields = [
  { key: "boredAfter", unit: "min", factor: 60 },
  { key: "sleepAfter", unit: "min", factor: 60 },
  { key: "longTaskAfter", unit: "s", factor: 1 },
  { key: "cpuStrained", unit: "%", factor: 1 },
  { key: "lowBattery", unit: "%", factor: 1 },
] as const

const hours = Array.from({ length: 24 }, (_, hour) => hour)

/**
 * Settings → KURISU → Companion: the desktop companion, do-not-disturb and quiet hours, the summon shortcut, the
 * character's thresholds and reduced motion. Main applies each change at once and saves it.
 */
export default function CompanionSettings(props: { row: (title: string, description: string, control: JSX.Element) => JSX.Element }) {
  const ctx = useExtension<typeof definition>()
  const [recording, setRecording] = createSignal(false)
  const [message, setMessage] = createSignal<string>()

  const client = () => {
    const live = ctx.uses.companion()

    return live.status === "active" ? live.value : undefined
  }

  const view = () => client()?.state()
  const settings = () => view()?.settings

  const call = (run: (companion: NonNullable<ReturnType<typeof client>>) => Promise<void>) => {
    const companion = client()

    if (companion) void run(companion).catch(() => setMessage(ctx.t("connection.unavailable")))
  }

  // While recording, the next allowed combination becomes the shortcut; Escape cancels.
  const onKey = (event: KeyboardEvent) => {
    if (!recording()) return
    event.preventDefault()
    event.stopPropagation()
    const next = acceleratorFrom(event)

    if (next === undefined) return
    setRecording(false)

    if (next === "cancel") return
    call(async (companion) => {
      const registered = await companion.setShortcut(next, { signal: ctx.signal })

      setMessage(registered ? undefined : ctx.t("settings.companion.shortcut.taken", { shortcut: readable(next) }))
    })
  }

  document.addEventListener("keydown", onKey, true)
  onCleanup(() => document.removeEventListener("keydown", onKey, true))

  const setThreshold = (key: (typeof fields)[number]["key"], factor: number, raw: string) => {
    const current = settings()?.thresholds

    if (!current) return
    const next = decodeThresholds({ ...current, [key]: Number(raw) * factor })

    if (Option.isNone(next)) return void setMessage(ctx.t("settings.companion.thresholds.invalid"))
    setMessage(undefined)
    call((companion) => companion.setThresholds(next.value, { signal: ctx.signal }))
  }

  return (
    <section class="settings-section" aria-label={ctx.t("settings.companion")} id="settings-kurisu-companion">
      <h3 class="settings-section-title">{ctx.t("settings.companion")}</h3>
      <Show when={settings()} fallback={<p class="text-12-regular text-v2-text-text-muted">{ctx.t("connection.unavailable")}</p>}>
        {(current) => (
          <div data-component="settings-list">
            {props.row(
              ctx.t("settings.companion.enabled.title"),
              ctx.t("settings.companion.enabled.description"),
              <Switch
                checked={view()?.enabled ?? false}
                onChange={(checked) => call((companion) => companion.setEnabled(checked, { signal: ctx.signal }))}
              />,
            )}
            {props.row(
              ctx.t("settings.companion.dnd.title"),
              ctx.t("settings.companion.dnd.description"),
              <Switch
                checked={view()?.dnd ?? false}
                onChange={(checked) => call((companion) => companion.setDnd(checked, { signal: ctx.signal }))}
              />,
            )}
            {props.row(
              ctx.t("settings.companion.quiet.title"),
              ctx.t("settings.companion.quiet.description"),
              <div class="flex items-center gap-2">
                <Switch
                  checked={current().quiet !== null}
                  onChange={(checked) =>
                    call((companion) =>
                      companion.setQuiet(checked ? { from: 22, until: 7 } : null, { signal: ctx.signal }),
                    )
                  }
                />
                <Show when={current().quiet}>
                  {(quiet) => (
                    <>
                      <HourSelect
                        label={ctx.t("settings.companion.quiet.from")}
                        value={quiet().from}
                        onChange={(from) =>
                          call((companion) => companion.setQuiet({ ...quiet(), from }, { signal: ctx.signal }))
                        }
                      />
                      <span class="text-12-regular text-v2-text-text-muted">–</span>
                      <HourSelect
                        label={ctx.t("settings.companion.quiet.until")}
                        value={quiet().until}
                        onChange={(until) =>
                          call((companion) => companion.setQuiet({ ...quiet(), until }, { signal: ctx.signal }))
                        }
                      />
                    </>
                  )}
                </Show>
              </div>,
            )}
            {props.row(
              ctx.t("settings.companion.shortcut.title"),
              current().registered
                ? ctx.t("settings.companion.shortcut.description")
                : ctx.t("settings.companion.shortcut.unregistered"),
              <div class="flex items-center gap-2">
                <kbd class="rounded border border-v2-border-border-base px-1.5 text-12-medium">
                  {readable(current().shortcut)}
                </kbd>
                <Button
                  size="small"
                  variant="neutral"
                  aria-pressed={recording()}
                  onClick={() => {
                    setMessage(undefined)
                    setRecording(!recording())
                  }}
                >
                  {recording() ? ctx.t("settings.companion.shortcut.recording") : ctx.t("settings.companion.shortcut.change")}
                </Button>
              </div>,
            )}
            {props.row(
              ctx.t("settings.companion.thresholds.title"),
              ctx.t("settings.companion.thresholds.description"),
              <div class="flex flex-col items-end gap-1.5">
                <For each={fields}>
                  {(field) => (
                    <label class="flex items-center gap-2 text-12-regular">
                      <span>{ctx.t(`settings.companion.thresholds.${field.key}`)}</span>
                      <input
                        type="number"
                        min="0"
                        class="w-16 rounded border border-v2-border-border-base bg-transparent px-1.5 py-0.5 text-end"
                        value={Math.round(current().thresholds[field.key] / field.factor)}
                        onChange={(event) => setThreshold(field.key, field.factor, event.currentTarget.value)}
                      />
                      <span class="w-6 text-v2-text-text-muted">{field.unit}</span>
                    </label>
                  )}
                </For>
                <Button
                  size="small"
                  variant="ghost"
                  onClick={() => call((companion) => companion.setThresholds(null, { signal: ctx.signal }))}
                >
                  {ctx.t("settings.companion.thresholds.reset")}
                </Button>
              </div>,
            )}
            {props.row(
              ctx.t("settings.companion.motion.title"),
              ctx.t("settings.companion.motion.description"),
              <SegmentedControl
                value={current().motion}
                aria-label={ctx.t("settings.companion.motion.title")}
                onChange={(value) => {
                  if (value === "system" || value === "reduce" || value === "full")
                    call((companion) => companion.setMotion(value, { signal: ctx.signal }))
                }}
              >
                <SegmentedControlItem value="system">{ctx.t("settings.companion.motion.system")}</SegmentedControlItem>
                <SegmentedControlItem value="reduce">{ctx.t("settings.companion.motion.reduce")}</SegmentedControlItem>
                <SegmentedControlItem value="full">{ctx.t("settings.companion.motion.full")}</SegmentedControlItem>
              </SegmentedControl>,
            )}
            <Show when={message()}>
              {(text) => (
                <p class="text-12-regular text-text-danger-base" role="alert">
                  {text()}
                </p>
              )}
            </Show>
          </div>
        )}
      </Show>
    </section>
  )
}

// An hour of the day as a native select, "22:00".
function HourSelect(props: { label: string; value: number; onChange(hour: number): void }) {
  return (
    <select
      aria-label={props.label}
      class="rounded border border-v2-border-border-base bg-transparent px-1 py-0.5 text-12-regular"
      value={props.value}
      onChange={(event) => props.onChange(Number(event.currentTarget.value))}
    >
      <For each={hours}>{(hour) => <option value={hour}>{`${String(hour).padStart(2, "0")}:00`}</option>}</For>
    </select>
  )
}
