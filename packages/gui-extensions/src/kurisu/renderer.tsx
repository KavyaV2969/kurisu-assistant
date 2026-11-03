import { Dialog } from "@opencode/ui/dialog"
import { lazy, onCleanup, Suspense } from "solid-js"
import {
  Command,
  createKeyed,
  onIdle,
  Panel,
  SettingsPage,
  Style,
  Surface,
  TitlebarItem,
  type DialogHandle,
  type PanelTab,
  type Setup,
} from "../sdk"
import { waiting } from "./agent"
import { createBlips } from "./audio/blips"
import { createChat } from "./chat"
import { install } from "./harness"
import type definition from "./index"
import { volume } from "./presentation"
import { trackActivity, trackRun } from "./runs"
import { createSubmitter } from "./submit"
import { kurisuStyle } from "./theme"
import { createWindowState } from "./window"

const setup: Setup<typeof definition> = (ctx) => {
  // KURISU's terminal identity applies to every window the app opens, its own surfaces included.
  ctx.add(Style, kurisuStyle())
  const View = lazy(() => import("./view"))
  const Taskbar = lazy(() => import("./companion/taskbar"))
  const Launcher = lazy(() => import("./companion/launcher"))
  const Settings = lazy(() => import("./settings"))
  const AgentSettings = lazy(() => import("./agent-settings"))
  // The view is the extension's only heavy chunk; compile it while the app idles so the first open never blanks.
  onCleanup(onIdle(() => void View.preload()))

  // One sound owner per window, shared by the panel and the Home dialog, so two views never play over each other.
  const prefs = ctx.stores.presentation
  const blips = createBlips(() => ({ muted: prefs.value.muted, volume: volume(prefs.value.volume) }))

  const runs = trackRun(ctx.uses.kurisu)
  const shared = createWindowState(blips, runs, trackActivity(ctx.uses.kurisu, runs.selected))

  // One submission path per window, shared by the panel, the Home dialog and the summonable companion's requests.
  const submitter = createSubmitter(ctx, shared)
  // One conversation controller per window: panel, Home dialog and companion read the same main-owned selection.
  const chat = createChat(ctx)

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
        <View shared={shared} submitter={submitter} chat={chat} />
      </Suspense>
    ),
  })

  // Panels exist only on a session screen, so Home and drafts open the same view elsewhere. Conversation needs no
  // coding session, and opening one here would create execution state just to talk.
  let dialog: DialogHandle | undefined

  const open = () => {
    const session = ctx.sessions.current()

    if (session) {
      ctx.layout.toggle(`${ctx.id}:main`, session)

      return
    }

    // On the desktop, the expanded companion is its own movable, resizable window beside the app, so neither
    // conversation hides the other. A modal dialog is only the fallback where companion windows do not exist.
    const live = ctx.uses.companion()

    if (live.status === "active") {
      const companion = live.value

      if (companion.state()?.launcher === "expanded") {
        void companion.dismiss().catch(() => undefined)

        return
      }

      void companion
        .summon()
        .then(() => companion.expand())
        .catch(() => undefined)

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
            <View shared={shared} submitter={submitter} chat={chat} />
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

  // The taskbar companion: main opens a surface window for it (companion/owner.ts); other windows never render it.
  const companion = ctx.uses.companion

  const liveCompanion = () => {
    const live = companion()

    return live.status === "active" ? live.value : undefined
  }

  const companionView = () => liveCompanion()?.state()

  const companionCall = (call: (client: NonNullable<ReturnType<typeof liveCompanion>>) => Promise<void>) => {
    const client = liveCompanion()

    if (client) void call(client).catch(() => undefined)
  }

  ctx.add(Surface, {
    id: "taskbar",
    render: () => (
      <Suspense>
        <Taskbar
          companion={companion}
          chat={chat}
          name={chat.pack().name ?? ctx.t("character.name")}
          run={shared.run}
        />
      </Suspense>
    ),
  })

  // The summonable companion (SPEC.md Â§3.5): a command bar that expands; its window is opened by main (summon.ts).
  ctx.add(Surface, {
    id: "agent-settings",
    render: () => (
      <Suspense>
        <AgentSettings />
      </Suspense>
    ),
  })

  ctx.add(Surface, {
    id: "launcher",
    render: () => (
      <Suspense>
        <Launcher
          companion={companion}
          kurisu={ctx.uses.kurisu}
          shared={shared}
          chat={chat}
          pack={chat.pack}
          name={() => chat.pack().name ?? ctx.t("character.name")}
        />
      </Suspense>
    ),
  })

  // Launcher text arrives in the app window it was forwarded to and goes through this window's submitter, the same
  // path as the panel; the answer goes back to the launcher.
  createKeyed(companion, (client) => {
    client.on(
      "forward",
      (request) =>
        void submitter
          .send(request.text, { target: request.target, run: request.run })
          .then((sent) =>
            client
              .answer({ id: request.id, message: sent.message ?? null, run: sent.run ?? null }, { signal: ctx.signal })
              .catch(() => undefined),
          ),
    )
    // "Technical details" from the companion: OpenCode's own interface on the run's session.
    client.on("session", (target) => {
      try {
        ctx.sessions.open(target.server, target.session)
      } catch {
        // The server left the list meanwhile; nothing to show.
      }
    })
    // The companion shows this window's new-task configuration, since it has no server or project of its own.
    createKeyed(
      () => submitter.configuration(),
      (configuration) => void client.configuration(configuration, { signal: ctx.signal }).catch(() => undefined),
    )
  })

  // The companion asks the last focused main window to open KURISU's view or settings.
  createKeyed(
    companion,
    (client) =>
      void client.on("open", (request) => {
        if (request === "opencode-settings") return ctx.layout.settings("general")

        return request === "settings" ? ctx.layout.settings("kurisu") : open()
      }),
  )

  ctx.add(Command, {
    id: "companion-summon",
    get title() {
      return ctx.t("command.companion.summon")
    },
    get group() {
      return group()
    },
    get enabled() {
      return companionView() !== undefined
    },
    run: () => companionCall((client) => client.summon()),
  })

  ctx.add(Command, {
    id: "companion-toggle",
    get title() {
      return companionView()?.enabled === false ? ctx.t("command.companion.show") : ctx.t("command.companion.hide")
    },
    get group() {
      return group()
    },
    get enabled() {
      return companionView() !== undefined
    },
    run: () => companionCall((client) => client.setEnabled(companionView()?.enabled === false)),
  })

  ctx.add(Command, {
    id: "companion-dnd",
    get title() {
      return companionView()?.dnd ? ctx.t("command.companion.dndOff") : ctx.t("command.companion.dndOn")
    },
    get group() {
      return group()
    },
    get enabled() {
      return companionView() !== undefined
    },
    run: () => companionCall((client) => client.setDnd(!companionView()?.dnd)),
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
        {
          id: "settings-kurisu-companion",
          title: ctx.t("settings.companion"),
          keywords: "companion taskbar shortcut hotkey quiet hours do not disturb thresholds motion",
        },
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
