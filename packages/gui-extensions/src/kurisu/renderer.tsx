import { Dialog } from "@opencode/ui/dialog"
import { lazy, onCleanup, Suspense } from "solid-js"
import {
  Command,
  onIdle,
  Panel,
  SettingsPage,
  TitlebarItem,
  type DialogHandle,
  type PanelTab,
  type Setup,
} from "../sdk"
import { waiting } from "./agent"
import { createBlips } from "./audio/blips"
import { install } from "./harness"
import type definition from "./index"
import { volume } from "./presentation"
import { trackActivity, trackRun } from "./runs"
import { createWindowState } from "./window"

const setup: Setup<typeof definition> = (ctx) => {
  const View = lazy(() => import("./view"))
  const Settings = lazy(() => import("./settings"))
  // The view is the extension's only heavy chunk; compile it while the app idles so the first open never blanks.
  onCleanup(onIdle(() => void View.preload()))

  // One sound owner per window, shared by the panel and the Home dialog, so two views never play over each other.
  const prefs = ctx.stores.presentation
  const blips = createBlips(() => ({ muted: prefs.value.muted, volume: volume(prefs.value.volume) }))

  const runs = trackRun(ctx.uses.kurisu)
  const shared = createWindowState(blips, runs, trackActivity(ctx.uses.kurisu, runs.selected))

  onCleanup(() => blips.dispose())

  // Development builds only (production bundles drop it): the bridge acceptance harness, see harness.ts.
  if (import.meta.env.DEV) install(ctx.uses.kurisu, ctx.signal)

  // One stable pinned tab, so the host never remounts its trigger.
  const tabs: readonly PanelTab[] = [
    {
      id: "main",
      get title() {
        return ctx.t("title")
      },
      pinned: true,
    },
  ]

  ctx.add(Panel, {
    id: "main",
    region: "side",
    list: () => tabs,
    render: () => (
      <Suspense>
        <View shared={shared} />
      </Suspense>
    ),
  })

  // Panels exist only on a session screen, so Home and drafts open the same view in a dialog instead. Conversation
  // needs no coding session, and opening one here would create execution state just to talk.
  let dialog: DialogHandle | undefined

  const open = () => {
    const session = ctx.sessions.current()

    if (session) {
      ctx.layout.toggle(`${ctx.id}:main`, session)

      return
    }

    if (dialog) {
      dialog.close()
      dialog = undefined

      return
    }

    dialog = ctx.dialogs.open((handle) => {
      onCleanup(() => {
        if (dialog === handle) dialog = undefined
      })

      return (
        <Dialog size="large">
          <Suspense>
            <View shared={shared} />
          </Suspense>
        </Dialog>
      )
    })
  }

  // The titlebar pill stays visible with KURISU closed, so it carries the count of requests waiting for the user.
  ctx.add(TitlebarItem, (): TitlebarItem => {
    const count = waiting(shared.run())

    return {
      id: "open",
      icon: "speech-bubble",
      label: count > 0 ? ctx.t("titlebar.waiting", { count: String(count) }) : ctx.t("titlebar.label"),
      title: count > 0 ? ctx.plural("titlebar.waiting.title", count) : ctx.t("titlebar.title"),
      pressed: count > 0,
      run: open,
    }
  })

  // Palette commands carry the "Kurisu" group and no composer slash name: the native composer keeps `/agent` and
  // `/model`, and KURISU's input reads its own slash commands, so neither routes the other's input.
  const group = () => ctx.t("command.group")
  const kurisu = ctx.uses.kurisu

  const setMode = (mode: "chat" | "agent") => {
    const live = kurisu()

    if (live.status !== "active") return
    shared.choose(mode)
    // A failed save clears the choice, so open views show main's value again.
    live.value.setMode(mode, { signal: ctx.signal }).catch(() => {
      if (!ctx.signal.aborted) shared.choose(undefined)
    })
  }

  ctx.add(Command, {
    id: "open",
    get title() {
      return ctx.t("command.open")
    },
    get group() {
      return group()
    },
    run: open,
  })

  ctx.add(Command, {
    id: "chat",
    get title() {
      return ctx.t("command.chat")
    },
    get group() {
      return group()
    },
    get enabled() {
      return kurisu().status === "active"
    },
    run: () => setMode("chat"),
  })

  ctx.add(Command, {
    id: "agent",
    get title() {
      return ctx.t("command.agent")
    },
    get group() {
      return group()
    },
    get enabled() {
      return kurisu().status === "active"
    },
    run: () => setMode("agent"),
  })

  ctx.add(Command, {
    id: "stop-audio",
    get title() {
      return ctx.t("command.stopAudio")
    },
    get group() {
      return group()
    },
    run: () => blips.stop(),
  })

  ctx.add(Command, {
    id: "settings",
    get title() {
      return ctx.t("command.settings")
    },
    get group() {
      return group()
    },
    run: () => ctx.layout.settings("kurisu"),
  })

  ctx.add(SettingsPage, {
    id: "kurisu",
    icon: "speech-bubble",
    get title() {
      return ctx.t("title")
    },
    get entries() {
      return [
        { id: "kurisu", title: ctx.t("title"), keywords: "kurisu character presentation voice sound" },
        { id: "settings-kurisu-chat", title: ctx.t("settings.chat.title") },
        { id: "settings-kurisu-agent", title: ctx.t("settings.agent.title") },
        { id: "settings-kurisu-reveal", title: ctx.t("settings.reveal.title"), keywords: "typewriter instant" },
        { id: "settings-kurisu-mute", title: ctx.t("settings.mute.title"), keywords: "sound audio" },
        { id: "settings-kurisu-volume", title: ctx.t("settings.volume.title"), keywords: "sound audio" },
      ]
    },
    render: () => (
      <Suspense>
        <Settings />
      </Suspense>
    ),
  })
}

export default setup
