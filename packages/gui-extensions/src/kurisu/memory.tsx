import { Button } from "@opencode/ui/button"
import { createSignal, For, Show } from "solid-js"
import { createKeyed, createLatest, useExtension } from "../sdk"
import { CHARACTER_MEMORY_TEXT, type CharacterMemoryRecord } from "./contract"
import type definition from "./index"

/**
 * Settings → KURISU → Memory: what the character remembers, with its provenance, and the controls to add and delete
 * it. Preferences shape tone; things the user reported stay labelled as reported; pinned reports keep their age and
 * limits. The model never writes here, and a deleted record stops reaching the next prompt.
 */
export function MemorySection() {
  const ctx = useExtension<typeof definition>()
  const kurisu = ctx.uses.kurisu
  const [tick, setTick] = createSignal(1)
  const [text, setText] = createSignal("")
  const [kind, setKind] = createSignal<"preference" | "reported-fact">("preference")
  const [notice, setNotice] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)

  const live = () => {
    const value = kurisu()

    return value.status === "active" ? value.value : undefined
  }

  const refresh = () => setTick((value) => value + 1)

  const memory = createLatest(
    () => (live() ? tick() : undefined),
    (_key, signal) => live()?.listCharacterMemory({}, { signal }) ?? Promise.reject(new Error("unavailable")),
  )

  // Another window or the main owner changed memory: read it again. The event carries identity only.
  createKeyed(kurisu, (client) => {
    client.on("characterMemoryChanged", refresh)
  })

  const records = () => (memory.latest?.result === "available" ? memory.latest.records : [])

  const act = async (action: () => Promise<{ readonly result: string; readonly reason?: string }>) => {
    setBusy(true)
    setNotice(undefined)

    try {
      const reply = await action()

      if (!ctx.signal.aborted && reply.result === "rejected")
        setNotice(ctx.t(`settings.memory.rejected.${reply.reason ?? "storage-failure"}`))
    } catch {
      if (!ctx.signal.aborted) setNotice(ctx.t("settings.saveFailed"))
    } finally {
      if (!ctx.signal.aborted) {
        setBusy(false)
        refresh()
      }
    }
  }

  const add = () => {
    const client = live()
    const value = text().trim()

    if (!client || value === "") return

    if (value.length > CHARACTER_MEMORY_TEXT) {
      setNotice(ctx.t("settings.memory.rejected.input-too-large"))

      return
    }

    void act(async () => {
      const reply =
        kind() === "preference"
          ? await client.upsertCharacterPreference(
              { text: value, source: "user-entered", scope: { kind: "global" } },
              { signal: ctx.signal },
            )
          : await client.rememberCharacterFact({ text: value, scope: { kind: "global" } }, { signal: ctx.signal })

      if (reply.result === "saved") setText("")

      return reply
    })
  }

  const remove = (record: CharacterMemoryRecord) => {
    const client = live()

    if (!client) return

    void act(() =>
      record.kind === "report-reference"
        ? client.unpinCharacterReport({ id: record.id }, { signal: ctx.signal })
        : client.deleteCharacterMemory({ id: record.id }, { signal: ctx.signal }),
    )
  }

  return (
    <section class="settings-section" aria-label={ctx.t("settings.memory")}>
      <h3 class="settings-section-title">{ctx.t("settings.memory")}</h3>
      <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.memory.description")}</p>
      <Show when={memory.latest?.result === "rejected"}>
        <p class="text-11-regular text-v2-text-text-muted" role="status">
          {ctx.t("settings.memory.unreadable")}
        </p>
      </Show>
      <Show when={memory.latest?.result === "available" && memory.latest.degraded}>
        <p class="text-11-regular text-v2-text-text-muted" role="status">
          {ctx.t("settings.memory.rejected.storage-failure")}
        </p>
      </Show>
      <div data-component="settings-list">
        <For
          each={records()}
          fallback={
            <div data-component="settings-row">
              <div data-slot="settings-row-copy">
                <div data-slot="settings-row-description">{ctx.t("settings.memory.empty")}</div>
              </div>
            </div>
          }
        >
          {(record) => (
            <div data-component="settings-row">
              <div data-slot="settings-row-copy">
                <div data-slot="settings-row-title">{label(record)}</div>
                <div data-slot="settings-row-description">
                  {ctx.t(`settings.memory.kind.${record.kind}`)} · {ctx.t(`settings.memory.scope.${record.scope.kind}`)} ·{" "}
                  {new Date(record.updatedAt).toLocaleDateString()}
                </div>
              </div>
              <div data-slot="settings-row-control">
                <Button size="small" variant="ghost" disabled={busy()} onClick={() => remove(record)}>
                  {record.kind === "report-reference" ? ctx.t("settings.memory.unpin") : ctx.t("settings.memory.delete")}
                </Button>
              </div>
            </div>
          )}
        </For>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <select
          class="rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
          aria-label={ctx.t("settings.memory.kind")}
          value={kind()}
          onChange={(event) => {
            const value = event.currentTarget.value

            if (value === "preference" || value === "reported-fact") setKind(value)
          }}
        >
          <option value="preference">{ctx.t("settings.memory.kind.preference")}</option>
          <option value="reported-fact">{ctx.t("settings.memory.kind.reported-fact")}</option>
        </select>
        <input
          class="min-w-0 flex-1 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
          aria-label={ctx.t("settings.memory.add")}
          placeholder={ctx.t(`settings.memory.placeholder.${kind()}`)}
          maxLength={CHARACTER_MEMORY_TEXT}
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") add()
          }}
        />
        <Button size="small" variant="neutral" disabled={busy() || live() === undefined || text().trim() === ""} onClick={add}>
          {ctx.t("settings.memory.add")}
        </Button>
      </div>
      <Show when={notice()}>
        {(message) => (
          <p class="text-11-regular text-v2-text-text-muted" role="status">
            {message()}
          </p>
        )}
      </Show>
    </section>
  )
}

/** The record's own words, or the report it pins. */
const label = (record: CharacterMemoryRecord) =>
  record.kind === "report-reference" ? `Report ${record.report} v${record.version}` : record.text
