import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Switch } from "@opencode/ui/switch"
import { Button } from "@opencode/ui/button"
import { createSignal, For, Show, type JSX } from "solid-js"
import { createLatest, useExtension } from "../sdk"
import type definition from "./index"
import { volume, type Presentation } from "./presentation"

/** Settings → KURISU: presentation, sound and the character transport. */
export default function SettingsView() {
  const ctx = useExtension<typeof definition>()
  const prefs = ctx.stores.presentation
  const kurisu = ctx.uses.kurisu
  const config = createLatest(kurisu, (client, signal) => client.getCharacterConfig({ signal }))
  const packs = createLatest(kurisu, (client, signal) => client.listCharacterPacks({ signal }))
  const [provider, setProvider] = createSignal<string>()
  const [model, setModel] = createSignal<string>()
  const [selectedPack, setSelectedPack] = createSignal<string>()
  const [notice, setNotice] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)

  const live = () => {
    const value = kurisu()

    return value.status === "active" ? value.value : undefined
  }

  const saveCharacter = async () => {
    const client = live()
    const providerID = provider() ?? config.latest?.providerID ?? ""
    const modelID = model() ?? config.latest?.modelID ?? ""

    if (!client) {
      setNotice(ctx.t("settings.character.unavailable"))

      return
    }

    if (providerID.trim() === "" || modelID.trim() === "") {
      setNotice(ctx.t("settings.character.required"))

      return
    }

    setSaving(true)
    setNotice(undefined)

    try {
      await client.setCharacterConfig({ providerID: providerID.trim(), modelID: modelID.trim() }, { signal: ctx.signal })
      setProvider(providerID.trim())
      setModel(modelID.trim())
      setNotice(ctx.t("settings.character.saved"))
    } catch {
      if (!ctx.signal.aborted) setNotice(ctx.t("settings.saveFailed"))
    } finally {
      if (!ctx.signal.aborted) setSaving(false)
    }
  }

  const choosePack = async (value: string) => {
    const client = live()

    if (!client) {
      setNotice(ctx.t("settings.character.unavailable"))

      return
    }

    const [id, version] = value.split("\u0000")

    if (!id || !version) return
    setSaving(true)
    setNotice(undefined)

    try {
      const reply = await client.selectCharacterPack({ id, version }, { signal: ctx.signal })

      setNotice(
        reply.result === "selected"
          ? ctx.t("settings.pack.selected")
          : ctx.t(`settings.pack.rejected.${reply.reason}`),
      )

      if (reply.result === "selected") setSelectedPack(value)
    } catch {
      if (!ctx.signal.aborted) setNotice(ctx.t("settings.saveFailed"))
    } finally {
      if (!ctx.signal.aborted) setSaving(false)
    }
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
        <section class="settings-section" aria-label={ctx.t("settings.character")}>
          <h3 class="settings-section-title">{ctx.t("settings.character")}</h3>
          <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.character.description")}</p>
          <div data-component="settings-list">
            <Row title={ctx.t("settings.character.provider")} description={ctx.t("settings.character.provider.description")}>
              <input
                class="w-48 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                aria-label={ctx.t("settings.character.provider")}
                placeholder="provider id"
                value={provider() ?? config.latest?.providerID ?? ""}
                onInput={(event) => setProvider(event.currentTarget.value)}
              />
            </Row>
            <Row title={ctx.t("settings.character.model")} description={ctx.t("settings.character.model.description")}>
              <div class="flex items-center gap-2">
                <input
                  class="w-48 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                  aria-label={ctx.t("settings.character.model")}
                  placeholder="model id"
                  value={model() ?? config.latest?.modelID ?? ""}
                  onInput={(event) => setModel(event.currentTarget.value)}
                />
                <Button size="small" variant="neutral" disabled={saving() || live() === undefined} onClick={() => void saveCharacter()}>
                  {ctx.t("settings.character.save")}
                </Button>
              </div>
            </Row>
            <Row title={ctx.t("settings.character.pack")} description={ctx.t("settings.character.pack.description")}>
              <select
                class="w-48 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                aria-label={ctx.t("settings.character.pack")}
                disabled={saving() || live() === undefined}
                value={
                  selectedPack() ??
                  (config.latest
                    ? `${config.latest.pack.id}\u0000${config.latest.pack.version}`
                    : "")
                }
                onChange={(event) => void choosePack(event.currentTarget.value)}
              >
                <Show when={config.latest === undefined}>
                  <option value="">{ctx.t("settings.character.loading")}</option>
                </Show>
                <For each={packs.latest?.packs ?? []}>
                  {(pack) => (
                    <option value={`${pack.id}\u0000${pack.version}`} disabled={!pack.available}>
                      {pack.name} · {pack.version}
                      {pack.available ? "" : ` · ${ctx.t("settings.character.pack.unavailable")}`}
                    </option>
                  )}
                </For>
              </select>
            </Row>
          </div>
          <p class="text-11-regular text-v2-text-text-muted">{ctx.t("settings.character.local")}</p>
          <Show when={notice()}>
            {(message) => (
              <p class="text-11-regular text-v2-text-text-muted" role="status">
                {message()}
              </p>
            )}
          </Show>
        </section>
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
