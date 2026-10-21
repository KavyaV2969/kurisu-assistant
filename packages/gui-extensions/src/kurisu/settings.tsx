import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Switch } from "@opencode/ui/switch"
import type { JSX } from "solid-js"
import { useExtension } from "../sdk"
import type definition from "./index"
import { volume, type Presentation } from "./presentation"

/** Settings → KURISU: presentation defaults and sound. The character and execution settings join once B and C land. */
export default function SettingsView() {
  const ctx = useExtension<typeof definition>()
  const prefs = ctx.stores.presentation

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
