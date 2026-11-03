import type { BrowserWindow } from "electron"
import os from "node:os"
import type { CharacterNarration, ExecutionSnapshot, Observation, RunId, SubmissionId } from "../contract"
import type { Persisted } from "../../sdk/core"
import type { Surfaces, SurfaceWindow, Windows } from "../../sdk/main"
import { defaults, type Thresholds } from "./config"
import type { CompanionPrefs, CompanionView, Forwarded, OpenRequest, Point, WindowEvent } from "./contract"
import type { CompanionEvent } from "./events"
import { createStateMachine } from "./machine"
import type { Native } from "./native"
import { keepInside, place, type Edge } from "./placement"
import { quitCompanion, stopIfIdle, type QuitChoice, type QuitService } from "./quit"
import { fromObservation, fromSnapshot } from "./source-execution"
import { presenceOf } from "./states"
import { batteryFrom, cpuPercent, cpuTimes, isQuiet, memoryPercent, type CpuTimes } from "./system"
import { createLauncher, type Launcher } from "./summon"

/** The taskbar window's size, DIPs: the character in one corner and room for the peek card beside it. */
export const taskbarSize = { width: 300, height: 240 }

type NarrationLine = {
  state: CharacterNarration["state"]
  text?: string
  expression?: string
  run?: RunId
  submission?: SubmissionId
}

type MutableCompanionView = { -readonly [K in keyof CompanionView]: CompanionView[K] }

/** B's narration as the companion shows it: available text only when it is ready, never as speech. */
const narrationView = (value: CharacterNarration): NarrationLine => {
  const result: NarrationLine = { state: value.state }

  if (value.state === "ready" && value.dialogue) {
    result.text = value.dialogue.segments
      .map((segment) => segment.text)
      .join(" ")
      .slice(0, 12_000)
    result.expression = value.dialogue.segments[0]?.expression
  }

  if (value.run) result.run = value.run

  if (value.submission) result.submission = value.submission

  return result
}

/** How often fullscreen apps are checked for, ms. */
const fullscreenPoll = 2_000

/** How often idle time, CPU, memory, battery and quiet hours are sampled, ms (Phase 3). */
const systemPoll = 5_000

/** What the companion owner needs from the KURISU main setup. */
export interface CompanionInput {
  readonly surfaces: Surfaces
  readonly windows: Windows
  readonly prefs: Persisted<CompanionPrefs, CompanionPrefs>
  /** The background service Quit manages; absent where this app does not own it. */
  readonly service?: QuitService
  /** Reports a service that would not stop at Quit. */
  failed?(): void
  /** Loads the native helpers; called once, when the window first opens. */
  native(): Promise<Native>
  readonly signal: AbortSignal
  t(key: string): string
  /** Publishes the view to every companion window (the Ipc provider's `changed`). */
  changed(): void
  /** Asks one main window to open KURISU's full view or settings. */
  open(request: OpenRequest, window: number): void
  /** Sends a launcher submission to one app window (the Ipc `forward` event). */
  forward(request: Forwarded, window: number): void
  /** Asks one app window to show a session (the Ipc `session` event). */
  session(target: { readonly server: string; readonly session: string }, window: number): void
  /** B's current live narration, for the companion's context line. */
  narration?(): CharacterNarration
  /** Opens the independent execution preferences window. */
  agentSettings?(): void
  now?(): number
}

/** The main-side companion: the single state machine, the taskbar window and the system sources that feed it. */
export interface Companion {
  /** Focuses OpenCode's main settings window. */
  openSettings(): void
  /** The view windows render. */
  view(): CompanionView
  /**
   * Feeds one of C's observations.
   *
   * @param observation - The observation, as the execution owner emits it.
   */
  observe(observation: Observation): void
  /**
   * Feeds one of C's run snapshots (preparation and queueing, before any observation).
   *
   * @param snapshot - The snapshot, as the execution owner emits it.
   */
  track(snapshot: ExecutionSnapshot): void
  /**
   * Applies a window's event.
   *
   * @param event - The event.
   */
  input(event: WindowEvent): void
  /**
   * The pointer entered or left the character in a companion window: only the character takes clicks.
   *
   * @param window - The calling window's id.
   * @param inside - Whether the pointer is over the character.
   */
  pointer(window: number, inside: boolean): void
  /**
   * Shows the context menu over the calling companion window: the taskbar character or the command bar.
   *
   * @param window - The calling window's id.
   */
  menu(window: number): void
  /**
   * Moves the taskbar character's window while the user Alt-drags it.
   *
   * @param window - The calling window's id; anything but the taskbar window is ignored.
   * @param point - The fixed grab point inside the renderer, CSS pixels.
   */
  move(window: number, point: Point): void
  /**
   * The user dropped the taskbar character: keep it on screen and remember the spot.
   *
   * @param window - The calling window's id; anything but the taskbar window is ignored.
   * @param point - The fixed grab point inside the renderer, CSS pixels.
   */
  moved(window: number, point: Point): void
  /**
   * Summons the command bar: next to the taskbar character when that is the caller, else as the shortcut does.
   *
   * @param window - The calling window's id.
   */
  summonFrom(window: number): void
  /**
   * Switches the taskbar companion on or off.
   *
   * @param enabled - On.
   */
  setEnabled(enabled: boolean): void
  /**
   * Turns do-not-disturb on or off.
   *
   * @param dnd - On.
   */
  setDnd(dnd: boolean): void
  /**
   * Sets or clears quiet hours.
   *
   * @param quiet - The hours, or null for none.
   */
  setQuiet(quiet: { readonly from: number; readonly until: number } | null): void
  /**
   * Sets the thresholds, or resets them with null.
   *
   * @param thresholds - The thresholds, or null for the defaults.
   */
  setThresholds(thresholds: Thresholds | null): void
  /**
   * Changes the summon shortcut; saved only when it registers.
   *
   * @param accelerator - An Electron accelerator.
   * @returns Whether it registered.
   */
  setShortcut(accelerator: string): boolean
  /**
   * Sets reduced motion for companion windows.
   *
   * @param motion - System, always reduce, or never.
   */
  setMotion(motion: "system" | "reduce" | "full"): void
  /** The summonable companion (window, shortcut, tray). */
  readonly launcher: Launcher
}

/**
 * Creates the companion owner. It holds every timer, listener and window it makes until `input.signal` aborts.
 *
 * @param input - Its dependencies.
 * @returns The companion.
 */
export function createCompanion(input: CompanionInput): Companion {
  const now = () => input.now?.() ?? Date.now()
  // Thresholds live in the companion store, so the settings page can change them without code (Phase 8).
  const machine = createStateMachine(input.prefs.value.thresholds ?? defaults, now())
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let systemTimer: ReturnType<typeof setInterval> | undefined
  let cpuSample: CpuTimes | undefined
  // The DND state last given to the machine: manual DND or quiet hours.
  let dndApplied = false
  let surface: SurfaceWindow | undefined
  let fullscreen: boolean | undefined
  let edge: Edge = "bottom"
  let native: Promise<Native> | undefined
  // Electron loads on first open, so an owner that never shows a window (switched off, or in tests) never needs it.
  let electron: typeof import("electron") | undefined

  const view = (): CompanionView => {
    const value: MutableCompanionView = {
      ...machine.view(),
      revision,
      enabled: input.prefs.value.enabled,
      dnd: input.prefs.value.dnd,
      edge,
      launcher: launcher.state(),
      configuration: launcher.configuration(),
      settings: {
        quiet: input.prefs.value.quiet ?? null,
        thresholds: input.prefs.value.thresholds ?? defaults,
        shortcut: launcher.shortcut().accelerator,
        registered: launcher.shortcut().registered,
        motion: input.prefs.value.motion ?? "system",
      },
    }

    if (input.narration) value.narration = narrationView(input.narration())

    return value
  }

  const publish = () => {
    revision += 1
    input.changed()
  }

  // The summonable companion (SPEC.md §3.5): a separate window from the taskbar character, same machine and view.
  const launcher = createLauncher({
    surfaces: input.surfaces,
    windows: input.windows,
    signal: input.signal,
    t: (key) => input.t(key),
    changed: publish,
    shortcut: () => input.prefs.value.shortcut,
    forward: (request, window) => input.forward(request, window),
    session: (target, window) => input.session(target, window),
    tray: {
      enabled: () => input.prefs.value.enabled,
      dnd: () => input.prefs.value.dnd,
      setEnabled: (enabled) => companion.setEnabled(enabled),
      setDnd: (dnd) => companion.setDnd(dnd),
      quit: () => quit(),
    },
  })

  // The character's menu and the tray both quit here, so neither can leave the service running unannounced.
  let quitting: Promise<void> | undefined
  let finish: (() => Promise<void>) | undefined

  // Every way out ends here once the windows have closed, so a route that skips the question cannot leave an idle service.
  const service = input.service

  if (service)
    void import("electron")
      .then(({ app }) =>
        app.once("will-quit", (event) => {
          event.preventDefault()
          void (finish?.() ?? stopIfIdle(service)).catch(() => input.failed?.()).finally(() => app.exit(0))
        }),
      )
      // Outside Electron (tests) there is no app to quit.
      .catch(() => undefined)

  const quit = () => {
    // One question at a time: Quit again while it is open must not stack a second dialog.
    quitting ??= import("electron").then(({ app, dialog }) =>
      quitCompanion({
        service: input.service,
        working: waiting.size > 0 || presenceOf(machine.view().revealed.state) === "busy",
        ask: async () => {
          const buttons: readonly QuitChoice[] = ["keep", "stop", "cancel"]

          const { response } = await dialog.showMessageBox({
            type: "question",
            message: input.t("companion.quit.message"),
            detail: input.t("companion.quit.detail"),
            buttons: buttons.map((choice) => input.t(`companion.quit.${choice}`)),
            defaultId: 0,
            cancelId: 2,
            noLink: true,
          })

          return buttons[response] ?? "cancel"
        },
        quit: (last) => {
          finish = last ?? (async () => undefined)
          app.quit()
        },
        failed: () => input.failed?.(),
      }).finally(() => {
        quitting = undefined
      }),
    )
  }

  // The machine holds no timers: wake it when its next time-based change is due (short states, long tasks).
  const schedule = () => {
    clearTimeout(timer)
    timer = undefined
    const at = machine.nextChange()

    if (at === undefined || input.signal.aborted) return
    timer = setTimeout(
      () => {
        machine.tick(now())
        schedule()
      },
      Math.max(0, at - now()),
    )
  }

  // Requests waiting for the user, for the tray (the machine holds them too, but only exposes the state).
  const waiting = new Set<string>()

  const dispatch = (event: CompanionEvent) => {
    if (input.signal.aborted) return
    machine.dispatch(event, now())
    schedule()

    const opened = event.type === "PERMISSION_REQUESTED" || event.type === "QUESTION_ASKED"

    if (!opened && event.type !== "PERMISSION_RESOLVED" && event.type !== "QUESTION_RESOLVED") return
    const before = waiting.size

    if (opened) waiting.add(event.id)
    else waiting.delete(event.id)

    if (waiting.size !== before) launcher.waiting(waiting.size)
  }

  // Places the window and publishes a new taskbar edge, so the surface lays the character and card out against it. A
  // spot the user dragged it to wins over the taskbar corner, kept inside its display's work area.
  const apply = (window: BrowserWindow, screen: Electron.Screen) => {
    const placement = placeTaskbar(screen)
    window.setBounds(placement.bounds)

    if (placement.edge === edge) return
    edge = placement.edge
    publish()
  }

  const placeTaskbar = (screen: Electron.Screen) => {
    const saved = input.prefs.value.position

    if (!saved) return place(screen.getPrimaryDisplay(), taskbarSize)

    const display = screen.getDisplayNearestPoint({ x: Math.round(saved.x), y: Math.round(saved.y) })

    return {
      edge: place(display, taskbarSize).edge,
      bounds: keepInside(display.workArea, { x: saved.x, y: saved.y, ...taskbarSize }),
    }
  }

  const reposition = () => {
    if (!surface || !electron) return
    apply(surface.window, electron.screen)
  }

  // A minimised window still reports visible, so it is brought back explicitly.
  const showOrHide = () => {
    if (!surface) return
    const hidden = machine.view().state === "hidden"

    if (hidden && surface.window.isVisible()) surface.hide()

    if (hidden) return

    if (surface.window.isMinimized()) surface.window.restore()

    if (!surface.window.isVisible()) surface.show()
  }

  const checkFullscreen = (native: Native) => {
    const next = native.fullscreen()

    if (next === undefined || next === fullscreen) return
    fullscreen = next
    dispatch({ type: next ? "FULLSCREEN_ON" : "FULLSCREEN_OFF" })
  }

  // Do-not-disturb is the user's switch or quiet hours; the machine hears only changes.
  const syncDnd = () => {
    const next = input.prefs.value.dnd || isQuiet(new Date(now()).getHours(), input.prefs.value.quiet)

    if (next === dndApplied) return
    dndApplied = next
    dispatch({ type: next ? "DND_ON" : "DND_OFF" })
  }

  // System-wide idle time (not just this app's windows), CPU, memory and battery. The machine publishes only visible
  // changes, so a sample that changes nothing sends nothing to the windows.
  const sampleSystem = (loaded: Native) => {
    if (!electron) return
    const hour = new Date(now()).getHours()
    const times = cpuTimes(os.cpus())
    const cpu = cpuSample ? cpuPercent(cpuSample, times) : 0
    const status = loaded.power()

    cpuSample = times
    dispatch({ type: "IDLE_TICK", idleSeconds: electron.powerMonitor.getSystemIdleTime(), hour })
    dispatch({
      type: "SYSTEM_STATS",
      cpu,
      memory: memoryPercent(os.freemem(), os.totalmem()),
      battery: status ? batteryFrom(status) : undefined,
    })
    syncDnd()
  }

  // After sleep or unlock the world may have changed (displays, fullscreen apps, a long gap since the last CPU sample):
  // place the window again and sample afresh instead of trusting the state from before.
  const wake = () => {
    reposition()
    cpuSample = undefined
    fullscreen = undefined
    void native?.then((loaded) => {
      if (!surface) return
      checkFullscreen(loaded)
      sampleSystem(loaded)
    })
  }

  // Display changes and polling run only while the window is open, so a switched-off companion costs nothing.
  const watch = (screen: Electron.Screen) => {
    screen.on("display-added", reposition)
    screen.on("display-removed", reposition)
    screen.on("display-metrics-changed", reposition)
    electron?.powerMonitor.on("resume", wake)
    electron?.powerMonitor.on("unlock-screen", wake)
    native ??= input.native()

    void native.then((loaded) => {
      if (!surface || poll !== undefined) return
      checkFullscreen(loaded)
      sampleSystem(loaded)
      poll = setInterval(() => checkFullscreen(loaded), fullscreenPoll)
      systemTimer = setInterval(() => sampleSystem(loaded), systemPoll)
    })
  }

  const unwatch = () => {
    electron?.screen.off("display-added", reposition)
    electron?.screen.off("display-removed", reposition)
    electron?.screen.off("display-metrics-changed", reposition)
    electron?.powerMonitor.off("resume", wake)
    electron?.powerMonitor.off("unlock-screen", wake)
    clearInterval(poll)
    poll = undefined
    clearInterval(systemTimer)
    systemTimer = undefined
    cpuSample = undefined

    // Nothing reports fullscreen while closed; reopening starts from what the next check finds.
    if (fullscreen) dispatch({ type: "FULLSCREEN_OFF" })
    fullscreen = undefined
  }

  const openSurface = async () => {
    if (surface || input.signal.aborted) return
    electron ??= await import("electron")

    // Switched off, closed or opened again while Electron loaded.
    if (surface || input.signal.aborted || !input.prefs.value.enabled) return
    const screen = electron.screen
    const placement = placeTaskbar(screen)
    edge = placement.edge

    const opened = input.surfaces.open({
      id: "taskbar",
      ...placement.bounds,
      transparent: true,
      alwaysOnTop: true,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
    })

    surface = opened
    // Clicks pass through until the renderer reports the pointer over the character.
    opened.window.setIgnoreMouseEvents(true, { forward: true })
    // "Show desktop" (Win+D) and some fullscreen apps minimise every window; the companion returns at once.
    opened.window.on("minimize", showOrHide)
    // The host also closes it with the last app window; stop watching then.
    opened.on("closed", () => {
      if (surface !== opened) return
      surface = undefined
      unwatch()
    })
    watch(screen)
    showOrHide()
  }

  const closeSurface = () => {
    const current = surface

    if (!current) return
    surface = undefined
    unwatch()
    current.close()
  }

  const focusMain = (request: OpenRequest) => {
    const target: BrowserWindow | undefined = input.windows.focused() ?? input.windows.list()[0]

    if (!target) return

    if (target.isMinimized()) target.restore()
    target.show()
    target.focus()
    input.open(request, target.id)
  }

  machine.subscribe(() => {
    publish()
    showOrHide()
  })

  input.signal.addEventListener("abort", () => {
    clearTimeout(timer)
    closeSurface()
  })

  syncDnd()

  if (input.prefs.value.enabled) void openSurface()

  const companion: Companion = {
    openSettings: () => focusMain("opencode-settings"),
    launcher,
    view,
    observe: (observation) => fromObservation(observation).forEach(dispatch),
    track: (snapshot) => fromSnapshot(snapshot).forEach(dispatch),
    input: (event) => dispatch(event),
    pointer(window, inside) {
      if (surface?.window.id !== window) return
      surface.window.setIgnoreMouseEvents(!inside, { forward: true })
    },
    menu(window) {
      const over = surface?.window.id === window ? surface.window : launcher.window()

      if (over?.id !== window || !electron) return
      const { Menu } = electron

      Menu.buildFromTemplate([
        { label: input.t("companion.menu.full"), click: () => focusMain("full") },
        { label: input.t("agent.settings.title"), click: () => input.agentSettings?.() },
        {
          label: input.t("companion.menu.dnd"),
          type: "checkbox",
          checked: input.prefs.value.dnd,
          click: () => companion.setDnd(!input.prefs.value.dnd),
        },
        { label: input.t("companion.menu.settings"), click: () => focusMain("settings") },
        { label: input.t("companion.menu.hide"), click: () => companion.setEnabled(false) },
        { type: "separator" },
        { label: input.t("companion.menu.quit"), click: quit },
      ]).popup({ window: over })
    },
    move(window, point) {
      if (surface?.window.id !== window || !electron) return
      const cursor = electron.screen.getCursorScreenPoint()
      const zoom = surface.window.webContents.getZoomFactor()

      surface.window.setPosition(Math.round(cursor.x - point.x * zoom), Math.round(cursor.y - point.y * zoom))
    },
    moved(window, point) {
      if (surface?.window.id !== window || !electron) return
      const cursor = electron.screen.getCursorScreenPoint()
      const zoom = surface.window.webContents.getZoomFactor()
      const display = electron.screen.getDisplayNearestPoint(cursor)

      const bounds = keepInside(display.workArea, {
        x: cursor.x - point.x * zoom,
        y: cursor.y - point.y * zoom,
        ...taskbarSize,
      })

      input.prefs.update((draft) => {
        draft.position = { x: bounds.x, y: bounds.y }
      })
      reposition()
    },
    summonFrom(window) {
      if (surface?.window.id === window) launcher.summon(surface.window.getBounds())
      else launcher.summon()
    },
    setEnabled(enabled) {
      input.prefs.update((draft) => {
        draft.enabled = enabled
      })

      if (enabled) void openSurface()
      else closeSurface()
      publish()
    },
    setDnd(dnd) {
      input.prefs.update((draft) => {
        draft.dnd = dnd
      })
      syncDnd()
      publish()
    },
    setQuiet(quiet) {
      input.prefs.update((draft) => {
        draft.quiet = quiet ?? undefined
      })
      syncDnd()
      publish()
    },
    setThresholds(next) {
      input.prefs.update((draft) => {
        draft.thresholds = next ?? undefined
      })
      machine.configure(next ?? defaults, now())
      schedule()
      publish()
    },
    setShortcut(accelerator) {
      const registered = launcher.setShortcut(accelerator)

      if (registered)
        input.prefs.update((draft) => {
          draft.shortcut = accelerator
        })
      publish()

      return registered
    },
    setMotion(motion) {
      input.prefs.update((draft) => {
        draft.motion = motion
      })
      publish()
    },
  }

  return companion
}
