import type { BrowserWindow } from "electron"
import type { Surfaces, SurfaceWindow, Windows } from "../../sdk/main"
import type { CompanionView, Forwarded, LauncherReply, LauncherSubmission, SharedConfiguration } from "./contract"
import { beside, centre, keepInside, type Rect } from "./placement"
import { trayIcon, trayIconWaiting } from "./tray-icon"

/** The summonable companion's sizes, DIPs (SPEC.md §3.5). */
export const launcherSizes = {
  // Tall enough for three lines of output above the input.
  collapsed: { width: 780, height: 150 },
  expanded: { width: 960, height: 720 },
} as const

/** The smallest the user can resize the expanded companion to, DIPs: below it the header and input clip in Courier. */
export const expandedMinimum = { width: 720, height: 520 } as const

/** The command bar stretches sideways only, between these widths, DIPs. The minimum still fits a usable input in Courier. */
export const collapsedWidths = { minimum: 640, maximum: 1400 } as const

/** The default global shortcut (PROGRESS.md Phase 4b plan; a setting comes with Phase 8). */
export const summonShortcut = "Control+Alt+K"

/** How long a forwarded submission may take to be answered by an app window, ms. */
const answerTimeout = 20_000

type LauncherState = CompanionView["launcher"]

/** What the launcher needs from the companion owner. */
export interface LauncherInput {
  readonly surfaces: Surfaces
  readonly windows: Windows
  readonly signal: AbortSignal
  t(key: string): string
  /** Publishes the companion view after a launcher change. */
  changed(): void
  /** Sends a submission to one app window (the Ipc `forward` event). */
  forward(request: Forwarded, window: number): void
  /** Asks one app window to show a session (the Ipc `session` event). */
  session(target: { readonly server: string; readonly session: string }, window: number): void
  /** The saved summon shortcut, if the user changed it. */
  shortcut(): string | undefined
  /** How long a forwarded submission may wait for its answer, ms; defaults to 20 s (tests shorten it). */
  readonly answerTimeout?: number
  /** The tray menu's toggles, owned by the companion. */
  readonly tray: {
    readonly enabled: () => boolean
    readonly dnd: () => boolean
    setEnabled(enabled: boolean): void
    setDnd(dnd: boolean): void
  }
}

/** The summonable companion window, its global shortcut and its tray icon. */
export interface Launcher {
  /** Hidden, collapsed or expanded. */
  state(): LauncherState
  /**
   * Shows the command bar and focuses it: next to `anchor` when the taskbar character summoned it, else where the user
   * last left it, else centred on the display under the pointer.
   *
   * @param anchor - The summoning character's screen bounds.
   */
  summon(anchor?: Rect): void
  /** The launcher's window while it exists, for menus shown over it. */
  window(): BrowserWindow | undefined
  /**
   * Shows how many requests wait for the user on the tray icon and tooltip, so they stay discoverable while every
   * companion window is hidden.
   *
   * @param waiting - The number of waiting requests.
   */
  waiting(waiting: number): void
  /** The summon shortcut in use (or wanted), and whether it registered. */
  shortcut(): { readonly accelerator: string; readonly registered: boolean }
  /**
   * Replaces the summon shortcut. The previous one is kept when the new one cannot be registered.
   *
   * @param accelerator - An Electron accelerator, e.g. "Control+Alt+K".
   * @returns Whether the new shortcut registered.
   */
  setShortcut(accelerator: string): boolean
  /** Hides the window; work continues. */
  dismiss(): void
  /** Grows to the expanded companion. */
  expand(): void
  /** Shrinks to the command bar. */
  collapse(): void
  /**
   * Forwards a launcher submission to the last focused app window and waits for its answer.
   *
   * @param submission - The instruction and its task.
   * @returns The window's answer.
   */
  submit(submission: LauncherSubmission): Promise<LauncherReply>
  /**
   * Settles a forwarded submission.
   *
   * @param id - The forwarded request's id.
   * @param reply - The window's answer.
   */
  answer(id: string, reply: LauncherReply): void
  /** The new-task configuration of the app window submissions go to. */
  configuration(): SharedConfiguration
  /**
   * Records an app window's new-task configuration.
   *
   * @param window - The reporting window's id.
   * @param configuration - Its configuration.
   */
  report(window: number, configuration: SharedConfiguration): void
  /**
   * Shows a session in the last focused app window and brings it to the front ("technical details", a request's own
   * session).
   *
   * @param target - The server and session.
   * @returns False when no app window is open to show it.
   */
  openSession(target: { readonly server: string; readonly session: string }): boolean
}

/**
 * Creates the launcher. Electron loads lazily and the shortcut and tray start only inside Electron, so the owner also
 * works where there is none (tests).
 *
 * @param input - Its dependencies.
 * @returns The launcher.
 */
export function createLauncher(input: LauncherInput): Launcher {
  let state: LauncherState = "hidden"
  let surface: SurfaceWindow | undefined
  let electron: typeof import("electron") | undefined
  let tray: Electron.Tray | undefined
  let pending = 0
  // False when another app owns the summon shortcut: the tray says so and stays the way in.
  let shortcut = true
  let accelerator = input.shortcut() ?? summonShortcut
  const waiting = new Map<string, (reply: LauncherReply) => void>()
  // Each app window's new-task configuration; launcher submissions go to the last focused one.
  const configurations = new Map<number, SharedConfiguration>()
  const target = () => input.windows.focused() ?? input.windows.list()[0]
  // Where the user last left each size, so moving or resizing the companion sticks for this session.
  const placed = new Map<"collapsed" | "expanded", Rect>()

  const set = (next: LauncherState) => {
    if (next === state) return
    state = next
    input.changed()
  }

  // The display under the pointer, so the companion appears where the user is looking.
  const area = () => {
    if (!electron) return undefined
    const screen = electron.screen

    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  }

  // The bar is a floating launcher above everything that stretches sideways; the expanded companion is an ordinary
  // resizable window the user can move, put behind the app or bring back, so it never covers another conversation.
  const resize = (window: BrowserWindow, next: "collapsed" | "expanded", anchor?: Rect) => {
    const current = area()
    const expanded = next === "expanded"
    const height = launcherSizes.collapsed.height

    window.setAlwaysOnTop(!expanded)
    window.setResizable(true)
    // Double-clicking a drag region maximises a frameless window; only the expanded companion should do that.
    window.setMaximizable(expanded)
    window.setMinimumSize(
      expanded ? expandedMinimum.width : collapsedWidths.minimum,
      expanded ? expandedMinimum.height : height,
    )
    // Unbounded while expanded; the bar keeps its height so only its width changes.
    window.setMaximumSize(expanded ? 0 : collapsedWidths.maximum, expanded ? 0 : height)

    if (!current) return

    const remembered = placed.get(next)

    const bounds = anchor
      ? beside(current, anchor, { width: placed.get("collapsed")?.width ?? launcherSizes.collapsed.width, height })
      : remembered
        ? keepInside(current, remembered)
        : centre(current, launcherSizes[next])

    window.setBounds(bounds)
  }

  // Records where the user moves or resizes the window, per size. `will-move` and `will-resize` fire for the user's own
  // drags only, never for the bounds this launcher sets.
  const remember = (bounds: Rect) => {
    if (state === "hidden") return
    placed.set(state, bounds)
  }

  // A display removed or rearranged while the companion shows could leave it off screen: bring it back inside the
  // display it is on, keeping where the user put it as far as that display allows.
  const recover = () => {
    if (!surface || !electron || state === "hidden") return
    const bounds = surface.window.getBounds()

    surface.window.setBounds(keepInside(electron.screen.getDisplayMatching(bounds).workArea, bounds))
  }

  const ensure = () => {
    if (surface || !electron || input.signal.aborted) return surface
    const current = area()
    const bounds = current ? centre(current, launcherSizes.collapsed) : launcherSizes.collapsed

    const opened = input.surfaces.open({
      id: "launcher",
      ...bounds,
      transparent: true,
      alwaysOnTop: true,
      focusable: true,
      skipTaskbar: true,
      resizable: false,
    })

    surface = opened
    opened.window.on("will-move", (_event, bounds) => remember(bounds))
    opened.window.on("will-resize", (_event, bounds) => remember(bounds))
    electron.screen.on("display-removed", recover)
    electron.screen.on("display-metrics-changed", recover)
    // The command bar is a launcher: it goes away when the user clicks elsewhere. The expanded companion stays.
    opened.window.on("blur", () => {
      if (state === "collapsed") dismiss()
    })
    opened.on("closed", () => {
      electron?.screen.off("display-removed", recover)
      electron?.screen.off("display-metrics-changed", recover)

      if (surface !== opened) return
      surface = undefined
      set("hidden")
    })

    return opened
  }

  const summon = (anchor?: Rect) => {
    const opened = ensure()

    if (!opened) return
    resize(opened.window, "collapsed", anchor)
    set("collapsed")
    opened.show()
    opened.window.focus()
  }

  const dismiss = () => {
    surface?.hide()
    set("hidden")
  }

  const toggle = () => {
    if (state !== "hidden" && surface?.window.isFocused()) dismiss()
    else summon()
  }

  // The tray's icon and tooltip: waiting requests, and a shortcut taken by another app.
  const refreshTray = () => {
    if (!tray || !electron) return
    tray.setImage(electron.nativeImage.createFromDataURL(pending > 0 ? trayIconWaiting : trayIcon))

    const count = input.t(pending === 1 ? "companion.tray.waiting.one" : "companion.tray.waiting.other")

    const parts = [
      input.t("companion.tray.tooltip"),
      pending > 0 ? count.replace("{{count}}", String(pending)) : "",
      shortcut ? "" : input.t("companion.tray.shortcutTaken"),
    ]

    tray.setToolTip(parts.filter((part) => part !== "").join(" · "))
  }

  // Registers a shortcut; an invalid accelerator counts as not registered.
  const register = (next: string) => {
    if (!electron) return false

    try {
      return electron.globalShortcut.register(next, () => toggle())
    } catch {
      return false
    }
  }

  const startSystem = async () => {
    // Shortcut and tray belong to a running desktop app only.
    if (!process.versions.electron) return
    electron = await import("electron")

    if (input.signal.aborted) return
    const { Menu, Tray, app, nativeImage } = electron

    // A closed app window's configuration no longer applies.
    input.windows.on("close", (window) => {
      if (configurations.delete(window.id)) input.changed()
    })

    // Another app may own the shortcut; the tray says so and still summons.
    shortcut = register(accelerator)

    // Relaunching the app summons the companion; the technical window opens only on explicit navigation.
    const secondInstance = (_event: Electron.Event, argv: string[]) => {
      if (!argv.some((arg) => arg.startsWith("opencode://"))) summon()
    }

    const activate = () => summon()

    app.on("second-instance", secondInstance)
    app.on("activate", activate)
    input.signal.addEventListener(
      "abort",
      () => {
        app.off("second-instance", secondInstance)
        app.off("activate", activate)
      },
      { once: true },
    )

    const menu = () =>
      Menu.buildFromTemplate([
        { label: input.t("companion.tray.summon"), click: () => summon() },
        {
          label: input.t("companion.tray.taskbar"),
          type: "checkbox",
          checked: input.tray.enabled(),
          click: () => input.tray.setEnabled(!input.tray.enabled()),
        },
        {
          label: input.t("companion.menu.dnd"),
          type: "checkbox",
          checked: input.tray.dnd(),
          click: () => input.tray.setDnd(!input.tray.dnd()),
        },
        { type: "separator" },
        // Quits the desktop app. OpenCode's background service is a separate process the app adopts or starts
        // (desktop service/background-service.ts), so its sessions are designed to keep running while KURISU stops
        // observing until the next start. Not yet verified end to end.
        { label: input.t("companion.menu.quit"), click: () => app.quit() },
      ])

    tray = new Tray(nativeImage.createFromDataURL(trayIcon))
    refreshTray()
    tray.on("click", () => summon())
    // Built when opened, so the checkboxes show the current choices.
    tray.on("right-click", () => tray?.popUpContextMenu(menu()))
  }

  void startSystem().catch(() => undefined)

  input.signal.addEventListener("abort", () => {
    if (shortcut) electron?.globalShortcut.unregister(accelerator)
    tray?.destroy()
    tray = undefined
    waiting.forEach((settle) => settle({ message: input.t("companion.launcher.noAnswer"), run: null }))
    waiting.clear()
    surface?.close()
  })

  return {
    state: () => state,
    summon,
    window: () => surface?.window,
    waiting(count) {
      if (count === pending) return
      pending = count
      refreshTray()
    },
    shortcut: () => ({ accelerator, registered: shortcut }),
    setShortcut(next) {
      if (!electron) return false

      if (next === accelerator && shortcut) return true

      if (shortcut) electron.globalShortcut.unregister(accelerator)

      if (register(next)) {
        accelerator = next
        shortcut = true
        refreshTray()
        input.changed()

        return true
      }

      // Keep the previous shortcut working.
      shortcut = register(accelerator)
      refreshTray()
      input.changed()

      return false
    },
    dismiss,
    expand() {
      if (!surface) return
      resize(surface.window, "expanded")
      set("expanded")
    },
    collapse() {
      if (!surface) return
      resize(surface.window, "collapsed")
      set("collapsed")
    },
    submit(submission) {
      const window = target()

      if (!window) return Promise.resolve({ message: input.t("companion.launcher.noWindow"), run: null })
      const id = crypto.randomUUID()

      return new Promise<LauncherReply>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          resolve({ message: input.t("companion.launcher.noAnswer"), run: null })
        }, input.answerTimeout ?? answerTimeout)

        waiting.set(id, (reply) => {
          clearTimeout(timer)
          resolve(reply)
        })
        input.forward({ id, ...submission }, window.id)
      })
    },
    answer(id, reply) {
      const settle = waiting.get(id)

      if (!settle) return
      waiting.delete(id)
      settle(reply)
    },
    configuration() {
      const window = target()

      return (window && configurations.get(window.id)) ?? { state: "missing", missing: "server" }
    },
    report(window, configuration) {
      configurations.set(window, configuration)
      input.changed()
    },
    openSession(session) {
      const window = target()

      if (!window) return false

      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      input.session(session, window.id)

      return true
    },
  }
}
