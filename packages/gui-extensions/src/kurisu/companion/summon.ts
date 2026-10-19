import type { BrowserWindow } from "electron"
import type { Surfaces, SurfaceWindow, Windows } from "../../sdk/main"
import type { CompanionView, Forwarded, LauncherReply } from "./contract"
import { centre } from "./placement"
import { trayIcon } from "./tray-icon"

/** The summonable companion's sizes, DIPs (SPEC.md §3.5). */
export const launcherSizes = {
  collapsed: { width: 640, height: 76 },
  expanded: { width: 960, height: 600 },
} as const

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
  /** Shows the command bar on the display under the pointer and focuses it. */
  summon(): void
  /** Hides the window; work continues. */
  dismiss(): void
  /** Grows to the expanded companion. */
  expand(): void
  /** Shrinks to the command bar. */
  collapse(): void
  /**
   * Forwards launcher text to the last focused app window and waits for its answer.
   *
   * @param text - The instruction.
   * @returns The window's answer.
   */
  submit(text: string): Promise<LauncherReply>
  /**
   * Settles a forwarded submission.
   *
   * @param id - The forwarded request's id.
   * @param message - The answer: a message when not accepted, else null.
   */
  answer(id: string, message: string | null): void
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
  const waiting = new Map<string, (reply: LauncherReply) => void>()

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

  const resize = (window: BrowserWindow, next: "collapsed" | "expanded") => {
    const current = area()

    if (current) window.setBounds(centre(current, launcherSizes[next]))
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
    // The command bar is a launcher: it goes away when the user clicks elsewhere. The expanded companion stays.
    opened.window.on("blur", () => {
      if (state === "collapsed") dismiss()
    })
    opened.on("closed", () => {
      if (surface !== opened) return
      surface = undefined
      set("hidden")
    })

    return opened
  }

  const summon = () => {
    const opened = ensure()

    if (!opened) return
    resize(opened.window, "collapsed")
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

  const startSystem = async () => {
    // Shortcut and tray belong to a running desktop app only.
    if (!process.versions.electron) return
    electron = await import("electron")

    if (input.signal.aborted) return
    const { globalShortcut, Menu, Tray, app, nativeImage } = electron

    // Another app may own the shortcut; the tray still summons.
    if (!globalShortcut.register(summonShortcut, toggle)) console.warn("kurisu: summon shortcut unavailable", summonShortcut)

    const menu = () =>
      Menu.buildFromTemplate([
        { label: input.t("companion.tray.summon"), click: summon },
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
        // Quits the desktop app only; the background service and its running work continue (service model).
        { label: input.t("companion.menu.quit"), click: () => app.quit() },
      ])

    tray = new Tray(nativeImage.createFromDataURL(trayIcon))
    tray.setToolTip(input.t("companion.tray.tooltip"))
    tray.on("click", summon)
    // Built when opened, so the checkboxes show the current choices.
    tray.on("right-click", () => tray?.popUpContextMenu(menu()))
  }

  void startSystem().catch(() => undefined)

  input.signal.addEventListener("abort", () => {
    electron?.globalShortcut.unregister(summonShortcut)
    tray?.destroy()
    tray = undefined
    waiting.forEach((settle) => settle({ message: input.t("companion.launcher.noAnswer") }))
    waiting.clear()
    surface?.close()
  })

  return {
    state: () => state,
    summon,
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
    submit(text) {
      const target = input.windows.focused() ?? input.windows.list()[0]

      if (!target) return Promise.resolve({ message: input.t("companion.launcher.noWindow") })
      const id = crypto.randomUUID()

      return new Promise<LauncherReply>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          resolve({ message: input.t("companion.launcher.noAnswer") })
        }, answerTimeout)

        waiting.set(id, (reply) => {
          clearTimeout(timer)
          resolve(reply)
        })
        input.forward({ id, text }, target.id)
      })
    },
    answer(id, message) {
      const settle = waiting.get(id)

      if (!settle) return
      waiting.delete(id)
      settle({ message })
    },
  }
}
