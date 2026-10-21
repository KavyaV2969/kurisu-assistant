import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Switch } from "@opencode/ui/switch"
import { Button } from "@opencode/ui/button"
import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { createLatest, useExtension } from "../sdk"
import { CHARACTER_REQUEST_LIMIT_MAX, type CharacterModelOption, type CharacterSettings } from "./contract"
import type definition from "./index"
import { MemorySection } from "./memory"
import { volume, type Presentation } from "./presentation"

/** Separates provider and model ids in one select value; neither id can contain it. */
const SEPARATOR = "\u0000"

/**
 * Settings → KURISU. The character and the execution agent are configured separately: the character's model only
 * speaks, the working model does the work. This page also shows where text is sent, the narration switches, request
 * usage and limits, and the character's memory.
 */
export default function SettingsView() {
  const ctx = useExtension<typeof definition>()
  const prefs = ctx.stores.presentation
  const kurisu = ctx.uses.kurisu
  // Bumped after a save so the reads below fetch again; the key is the number while the Ipc is active.
  const [tick, setTick] = createSignal(1)
  const [limit, setLimit] = createSignal<string>()
  // The key is held only while typed: it goes to main once and the field clears, whatever the answer.
  const [keyProvider, setKeyProvider] = createSignal<string>()
  const [key, setKey] = createSignal("")
  const [notice, setNotice] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)

  const live = () => {
    const value = kurisu()

    return value.status === "active" ? value.value : undefined
  }

  const refreshed = () => (live() ? tick() : undefined)
  const refresh = () => setTick((value) => value + 1)
  const unavailable = () => Promise.reject(new Error("the KURISU Ipc is not active"))

  const config = createLatest(refreshed, (_key, signal) => live()?.getCharacterConfig({ signal }) ?? unavailable())
  const packs = createLatest(refreshed, (_key, signal) => live()?.listCharacterPacks({ signal }) ?? unavailable())
  const models = createLatest(refreshed, (_key, signal) => live()?.listCharacterModels({ signal }) ?? unavailable())
  const settings = createLatest(refreshed, (_key, signal) => live()?.getCharacterSettings({ signal }) ?? unavailable())
  const usage = createLatest(refreshed, (_key, signal) => live()?.getCharacterUsage({ signal }) ?? unavailable())

  const listed = createMemo(() => (models.latest?.result === "listed" ? models.latest : undefined))

  const selectedModel = () => ({ providerID: config.latest?.providerID ?? "", modelID: config.latest?.modelID ?? "" })

  // The configured model stays visible even when the service does not offer it, marked so it is replaced.
  const missing = () => {
    const current = config.latest

    return current && current.providerID !== "" && !(listed()?.models ?? []).some((item) => same(item, current))
      ? current
      : undefined
  }

  const providers = () => listed()?.providers ?? []

  // The key goes to the chosen provider, else the character model's provider, else the first one listed.
  const keyTarget = () =>
    keyProvider() ??
    providers().find((item) => item.id === selectedModel().providerID)?.id ??
    providers()[0]?.id ??
    selectedModel().providerID

  const executionModel = () => listed()?.execution

  const run = async (action: () => Promise<string>) => {
    if (!live()) {
      setNotice(ctx.t("settings.character.unavailable"))

      return
    }

    setSaving(true)
    setNotice(undefined)

    try {
      const message = await action()

      if (!ctx.signal.aborted) setNotice(message)
    } catch {
      if (!ctx.signal.aborted) setNotice(ctx.t("settings.saveFailed"))
    } finally {
      if (!ctx.signal.aborted) {
        setSaving(false)
        refresh()
      }
    }
  }

  const saveKey = () =>
    run(async () => {
      const client = live()
      const providerID = keyTarget().trim()
      const value = key().trim()

      setKey("")

      if (!client) return ctx.t("settings.character.unavailable")

      if (providerID === "" || value === "") return ctx.t("settings.character.key.required")

      const reply = await client.setCharacterProviderKey({ providerID, key: value }, { signal: ctx.signal })

      return reply.result === "saved"
        ? ctx.t("settings.character.key.saved", { provider: providerID })
        : ctx.t(`settings.character.key.rejected.${reply.reason}`)
    })

  // Picking a model saves it at once: there is nothing else to confirm.
  const saveCharacter = (providerID: string, modelID: string) =>
    run(async () => {
      const client = live()

      if (!client) return ctx.t("settings.character.unavailable")

      await client.setCharacterConfig({ providerID, modelID }, { signal: ctx.signal })

      return ctx.t("settings.character.saved")
    })

  const choosePack = (value: string) =>
    run(async () => {
      const client = live()
      const [id, version] = value.split(SEPARATOR)

      if (!client || !id || !version) return ctx.t("settings.character.unavailable")

      const reply = await client.selectCharacterPack({ id, version }, { signal: ctx.signal })

      return reply.result === "selected"
        ? ctx.t("settings.pack.selected")
        : ctx.t(`settings.pack.rejected.${reply.reason}`)
    })

  const saveSettings = (next: CharacterSettings) =>
    run(async () => {
      const client = live()

      if (!client) return ctx.t("settings.character.unavailable")

      await client.setCharacterSettings(next, { signal: ctx.signal })
      setLimit(undefined)

      return ctx.t("settings.narration.saved")
    })

  const current = () => settings.latest

  const toggle = (field: "liveNarration" | "finalNarration", checked: boolean) => {
    const value = current()

    if (value) void saveSettings({ ...value, [field]: checked })
  }

  const applyLimit = () => {
    const value = current()
    const parsed = Number((limit() ?? String(value?.hourlyRequestLimit ?? 0)).trim())

    if (!value) return

    if (!Number.isInteger(parsed) || parsed < 0 || parsed > CHARACTER_REQUEST_LIMIT_MAX) {
      setNotice(ctx.t("settings.limit.invalid"))

      return
    }

    void saveSettings({ ...value, hourlyRequestLimit: parsed })
  }

  const choose = (mode: "chat" | "agent", value: string | null) => {
    if (value !== "silent" && value !== "vn" && value !== "voice") return
    const next: Presentation = value

    void prefs.update((draft) => {
      draft[mode] = next
    })
  }

  const presentation = (mode: "chat" | "agent") => (
    <SegmentedControl value={prefs.value[mode]} onChange={(value) => choose(mode, value)}>
      <SegmentedControlItem value="silent">{ctx.t("presentation.silent")}</SegmentedControlItem>
      <SegmentedControlItem value="vn" aria-label={ctx.t("presentation.vn")} title={ctx.t("presentation.vn")}>
        {ctx.t("presentation.vn.short")}
      </SegmentedControlItem>
      <SegmentedControlItem value="voice">{ctx.t("presentation.voice")}</SegmentedControlItem>
    </SegmentedControl>
  )

  const field =
    "w-56 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex flex-col gap-1">
            <h2 class="settings-tab-title">{ctx.t("title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.description")}</span>
          </div>
        </div>
      </div>
      <div class="settings-tab-body settings-tab-body--sectioned">
        <Show when={notice()}>
          {(message) => (
            <p class="text-12-regular text-v2-text-text-base" role="status">
              {message()}
            </p>
          )}
        </Show>
        <section class="settings-section" aria-label={ctx.t("settings.character")}>
          <h3 class="settings-section-title">{ctx.t("settings.character")}</h3>
          <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.character.description")}</p>
          <div data-component="settings-list">
            <Row title={ctx.t("settings.character.pack")} description={ctx.t("settings.character.pack.description")}>
              <select
                class={field}
                aria-label={ctx.t("settings.character.pack")}
                disabled={saving() || live() === undefined}
                onChange={(event) => void choosePack(event.currentTarget.value)}
              >
                <Show when={config.latest === undefined}>
                  <option value="">{ctx.t("settings.character.loading")}</option>
                </Show>
                <For each={packs.latest?.packs ?? []}>
                  {(pack) => (
                    <option
                      value={`${pack.id}${SEPARATOR}${pack.version}`}
                      disabled={!pack.available}
                      selected={pack.id === config.latest?.pack.id && pack.version === config.latest.pack.version}
                    >
                      {pack.name} · {pack.version}
                      {pack.available ? "" : ` · ${ctx.t("settings.character.pack.unavailable")}`}
                    </option>
                  )}
                </For>
              </select>
            </Row>
            <Row title={ctx.t("settings.character.key")} description={ctx.t("settings.character.key.description")}>
              <form
                class="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void saveKey()
                }}
              >
                <Show
                  when={providers().length > 0}
                  fallback={
                    <input
                      class="w-28 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                      aria-label={ctx.t("settings.character.provider")}
                      placeholder={ctx.t("settings.character.provider.placeholder")}
                      value={keyTarget()}
                      onInput={(event) => setKeyProvider(event.currentTarget.value)}
                    />
                  }
                >
                  <select
                    class="w-40 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                    aria-label={ctx.t("settings.character.provider")}
                    onChange={(event) => setKeyProvider(event.currentTarget.value)}
                  >
                    <For each={providers()}>
                      {(option) => (
                        <option value={option.id} selected={option.id === keyTarget()}>
                          {option.connected
                            ? ctx.t("settings.character.provider.connected", { name: option.name })
                            : option.name}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
                <input
                  type="password"
                  autocomplete="off"
                  spellcheck={false}
                  class="w-44 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                  aria-label={ctx.t("settings.character.key")}
                  placeholder={ctx.t("settings.character.key.placeholder")}
                  value={key()}
                  onInput={(event) => setKey(event.currentTarget.value)}
                />
                <Button
                  type="submit"
                  size="small"
                  variant="neutral"
                  disabled={saving() || live() === undefined || key().trim() === ""}
                >
                  {ctx.t("settings.character.key.save")}
                </Button>
              </form>
            </Row>
            <Row title={ctx.t("settings.character.model")} description={ctx.t("settings.character.model.description")}>
              <select
                class={field}
                aria-label={ctx.t("settings.character.model")}
                disabled={saving() || listed() === undefined}
                onChange={(event) => {
                  const [providerID, modelID] = event.currentTarget.value.split(SEPARATOR)

                  if (providerID && modelID) void saveCharacter(providerID, modelID)
                }}
              >
                <Show when={selectedModel().providerID === "" ? true : undefined}>
                  <option value="" selected>
                    {ctx.t("settings.character.model.choose")}
                  </option>
                </Show>
                <Show when={missing()}>
                  {(current) => (
                    <option value="" selected>
                      {ctx.t("settings.character.model.missing", {
                        model: current().modelID,
                        provider: current().providerID,
                      })}
                    </option>
                  )}
                </Show>
                <For each={listed()?.models ?? []}>
                  {(option) => (
                    // Selection is per option: a select's value set before its options render would fall back to the first.
                    <option value={`${option.providerID}${SEPARATOR}${option.modelID}`} selected={same(option, selectedModel())}>
                      {option.name || option.modelID} · {option.providerID}
                    </option>
                  )}
                </For>
              </select>
            </Row>
          </div>
          <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.character.credentials")}</p>
        </section>

        <section class="settings-section" aria-label={ctx.t("settings.execution")}>
          <h3 class="settings-section-title">{ctx.t("settings.execution")}</h3>
          <Button
            size="small"
            variant="ghost"
            disabled={!live()}
            onClick={() =>
              void live()
                ?.openAgentSettings()
                .catch(() => setNotice(ctx.t("settings.saveFailed")))
            }
          >
            {ctx.t("agent.settings.title")}
          </Button>
          <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.execution.description")}</p>
          <div data-component="settings-list">
            <Row
              title={ctx.t("settings.execution.backend")}
              description={ctx.t("settings.execution.backend.description")}
            >
              <span class="text-12-medium">OpenCode</span>
            </Row>
            <Row title={ctx.t("settings.execution.model")} description={ctx.t("settings.execution.model.description")}>
              <span class="text-12-medium">
                {executionModel() ? describe(executionModel()) : ctx.t("settings.execution.model.unknown")}
              </span>
            </Row>
          </div>
        </section>

        <section class="settings-section" aria-label={ctx.t("settings.destinations")}>
          <h3 class="settings-section-title">{ctx.t("settings.destinations")}</h3>
          <div data-component="settings-list">
            <Row
              title={ctx.t("settings.destinations.character")}
              description={ctx.t("settings.destinations.character.description")}
            >
              <span class="text-12-medium">
                {config.latest?.providerID ? config.latest.providerID : ctx.t("settings.destinations.none")}
              </span>
            </Row>
            <Row
              title={ctx.t("settings.destinations.execution")}
              description={ctx.t("settings.destinations.execution.description")}
            >
              <span class="text-12-medium">
                {executionModel()?.providerID ?? ctx.t("settings.execution.model.unknown")}
              </span>
            </Row>
            <Row
              title={ctx.t("settings.destinations.speech")}
              description={ctx.t("settings.destinations.speech.description")}
            >
              <span class="text-12-medium">{ctx.t("settings.destinations.none")}</span>
            </Row>
          </div>
        </section>

        <section class="settings-section" aria-label={ctx.t("settings.narration")}>
          <h3 class="settings-section-title">{ctx.t("settings.narration")}</h3>
          <div data-component="settings-list">
            <Row title={ctx.t("settings.narration.live")} description={ctx.t("settings.narration.live.description")}>
              <Switch
                checked={current()?.liveNarration ?? true}
                disabled={current() === undefined || saving()}
                onChange={(checked) => toggle("liveNarration", checked)}
              />
            </Row>
            <Row title={ctx.t("settings.narration.final")} description={ctx.t("settings.narration.final.description")}>
              <Switch
                checked={current()?.finalNarration ?? true}
                disabled={current() === undefined || saving()}
                onChange={(checked) => toggle("finalNarration", checked)}
              />
            </Row>
          </div>
        </section>

        <section class="settings-section" aria-label={ctx.t("settings.usage")}>
          <h3 class="settings-section-title">{ctx.t("settings.usage")}</h3>
          <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.usage.description")}</p>
          <div data-component="settings-list">
            <Row title={ctx.t("settings.limit.title")} description={ctx.t("settings.limit.description")}>
              <div class="flex items-center gap-2">
                <input
                  class="w-20 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                  inputmode="numeric"
                  aria-label={ctx.t("settings.limit.title")}
                  value={limit() ?? String(current()?.hourlyRequestLimit ?? 0)}
                  onInput={(event) => setLimit(event.currentTarget.value)}
                />
                <Button
                  size="small"
                  variant="neutral"
                  disabled={current() === undefined || saving()}
                  onClick={applyLimit}
                >
                  {ctx.t("settings.character.save")}
                </Button>
              </div>
            </Row>
            <Show when={usage.latest}>
              {(value) => (
                <>
                  <Row title={ctx.t("settings.usage.window")} description={ctx.t("settings.usage.window.description")}>
                    <span class="text-12-medium">
                      {value().limit > 0
                        ? `${value().windowRequests} / ${value().limit}`
                        : String(value().windowRequests)}
                      {value().refused > 0 ? ` · ${value().refused} ${ctx.t("settings.usage.refused")}` : ""}
                    </span>
                  </Row>
                  <For each={value().lanes}>
                    {(lane) => (
                      <Row
                        title={ctx.t(`settings.usage.lane.${lane.lane}`)}
                        description={ctx.t("settings.usage.lane.description")}
                      >
                        <span class="text-12-regular text-v2-text-text-muted">
                          {`${lane.requests} · ${lane.ready} ok · ${lane.failed + lane.timeout} failed · ${lane.cancelled} stopped · ${lane.invalidOutput} invalid`}
                          {lane.meanLatencyMs !== undefined ? ` · ${(lane.meanLatencyMs / 1000).toFixed(1)} s` : ""}
                        </span>
                      </Row>
                    )}
                  </For>
                </>
              )}
            </Show>
          </div>
          <div class="flex items-center justify-between gap-2">
            <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.usage.unknown")}</p>
            <Button size="small" variant="ghost" disabled={live() === undefined} onClick={refresh}>
              {ctx.t("settings.usage.refresh")}
            </Button>
          </div>
        </section>

        <MemorySection />

        <section class="settings-section" aria-label={ctx.t("settings.presentation")}>
          <h3 class="settings-section-title">{ctx.t("settings.presentation")}</h3>
          <div data-component="settings-list">
            <Row title={ctx.t("settings.chat.title")} description={ctx.t("settings.chat.description")}>
              <div data-action="settings-kurisu-chat">{presentation("chat")}</div>
            </Row>
            <Row title={ctx.t("settings.agent.title")} description={ctx.t("settings.agent.description")}>
              <div data-action="settings-kurisu-agent">{presentation("agent")}</div>
            </Row>
            <Row title={ctx.t("settings.reveal.title")} description={ctx.t("settings.reveal.description")}>
              <div data-action="settings-kurisu-reveal">
                <SegmentedControl
                  value={prefs.value.reveal}
                  onChange={(value) => {
                    if (value !== "instant" && value !== "typewriter") return
                    void prefs.update((draft) => {
                      draft.reveal = value
                    })
                  }}
                >
                  <SegmentedControlItem value="instant">{ctx.t("settings.reveal.instant")}</SegmentedControlItem>
                  <SegmentedControlItem value="typewriter">{ctx.t("settings.reveal.typewriter")}</SegmentedControlItem>
                </SegmentedControl>
              </div>
            </Row>
          </div>
        </section>

        <section class="settings-section" aria-label={ctx.t("settings.sound")}>
          <h3 class="settings-section-title">{ctx.t("settings.sound")}</h3>
          <div data-component="settings-list">
            <Row title={ctx.t("settings.mute.title")} description={ctx.t("settings.mute.description")}>
              <div data-action="settings-kurisu-mute">
                <Switch
                  checked={prefs.value.muted}
                  onChange={(checked) =>
                    void prefs.update((draft) => {
                      draft.muted = checked
                    })
                  }
                />
              </div>
            </Row>
            <Row title={ctx.t("settings.volume.title")} description={ctx.t("settings.volume.description")}>
              <div data-action="settings-kurisu-volume" class="flex items-center gap-2">
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={Math.round(volume(prefs.value.volume) * 100)}
                  aria-label={ctx.t("settings.volume.title")}
                  onChange={(event) => {
                    const next = volume(Number(event.currentTarget.value) / 100)

                    void prefs.update((draft) => {
                      draft.volume = next
                    })
                  }}
                />
                <span class="w-10 text-end text-12-regular text-v2-text-text-muted">
                  {Math.round(volume(prefs.value.volume) * 100)}%
                </span>
              </div>
            </Row>
          </div>
        </section>
      </div>
    </>
  )
}

const same = (
  left: { readonly providerID: string; readonly modelID: string },
  right: { readonly providerID: string; readonly modelID: string },
) => left.providerID === right.providerID && left.modelID === right.modelID

const describe = (model: CharacterModelOption | undefined) =>
  model ? `${model.name || model.modelID} · ${model.providerID}` : ""

// The host's settings row markup; its stylesheet is loaded with the settings screen.
function Row(props: { title: string; description: string; children: JSX.Element }) {
  return (
    <div data-component="settings-row">
      <div data-slot="settings-row-copy">
        <div data-slot="settings-row-title">{props.title}</div>
        <div data-slot="settings-row-description">{props.description}</div>
      </div>
      <div data-slot="settings-row-control">{props.children}</div>
    </div>
  )
}
