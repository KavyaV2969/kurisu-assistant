import { describe, expect, test } from "bun:test"
import type { BrowserWindow } from "electron"
import { RunId } from "../contract"
import type { Forwarded } from "./contract"
import { createLauncher, type LauncherInput } from "./summon"

// The cross-window path of the summonable companion: main forwards launcher submissions to one app window and settles
// each by its own id. Outside Electron the launcher opens no window, shortcut or tray, so this runs under bun.

const appWindow = (id: number) => ({ id, isMinimized: () => false, restore() {}, show() {}, focus() {} })

const setup = (windows: readonly ReturnType<typeof appWindow>[], overrides: Partial<LauncherInput> = {}) => {
  const forwarded: { readonly request: Forwarded; readonly window: number }[] = []
  const sessions: { readonly server: string; readonly session: string; readonly window: number }[] = []
  const controller = new AbortController()
  let changes = 0

  const unused = (): never => {
    throw new Error("not used in this test")
  }

  const launcher = createLauncher({
    surfaces: { open: unused },
    windows: {
      get: unused,
      // SAFETY: the launcher reads only `id` and the window-state methods the stand-in provides.
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
      list: () => windows as unknown as readonly BrowserWindow[],
      // SAFETY: as for `list`, a stand-in app window with the members the launcher reads.
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
      focused: () => windows[0] as unknown as BrowserWindow | undefined,
      on: unused,
    },
    signal: controller.signal,
    t: (key) => key,
    changed: () => void changes++,
    shortcut: () => undefined,
    forward: (request, window) => void forwarded.push({ request, window }),
    session: (target, window) => void sessions.push({ ...target, window }),
    tray: { enabled: () => true, dnd: () => false, setEnabled: unused, setDnd: unused, quit: unused },
    ...overrides,
  })

  return { launcher, forwarded, sessions, controller, changes: () => changes }
}

const run = RunId.make("krn_01")

describe("launcher submissions", () => {
  test("go to the focused app window with the task chosen in the companion, and settle with its answer", async () => {
    const { launcher, forwarded } = setup([appWindow(7)])
    const reply = launcher.submit({ text: "fix the build", target: "continue", run })

    expect(forwarded).toEqual([{ request: { id: expect.any(String), text: "fix the build", target: "continue", run }, window: 7 }])
    launcher.answer(forwarded[0]!.request.id, { message: null, run })
    expect(await reply).toEqual({ message: null, run })
  })

  test("two at once each get their own answer, whatever order they come back in", async () => {
    const { launcher, forwarded } = setup([appWindow(7)])
    const first = launcher.submit({ text: "one", target: "new" })
    const second = launcher.submit({ text: "two", target: "new" })

    launcher.answer(forwarded[1]!.request.id, { message: "refused", run: null })
    launcher.answer(forwarded[0]!.request.id, { message: null, run })
    expect(await first).toEqual({ message: null, run })
    expect(await second).toEqual({ message: "refused", run: null })
  })

  test("with no app window open nothing is forwarded and the companion says why", async () => {
    const { launcher, forwarded } = setup([])

    expect(await launcher.submit({ text: "x", target: "new" })).toEqual({ message: "companion.launcher.noWindow", run: null })
    expect(forwarded).toEqual([])
  })

  test("an unanswered submission times out with a message; a late or unknown answer changes nothing", async () => {
    const { launcher, forwarded } = setup([appWindow(7)], { answerTimeout: 20 })
    const reply = await launcher.submit({ text: "x", target: "new" })

    expect(reply).toEqual({ message: "companion.launcher.noAnswer", run: null })
    launcher.answer(forwarded[0]!.request.id, { message: null, run })
    launcher.answer("unknown", { message: null, run })
  })

  test("closing the extension settles what is still waiting", async () => {
    const { launcher, controller } = setup([appWindow(7)])
    const reply = launcher.submit({ text: "x", target: "new" })

    controller.abort()
    expect(await reply).toEqual({ message: "companion.launcher.noAnswer", run: null })
  })
})

describe("shared configuration and sessions", () => {
  test("the companion shows the new-task configuration of the window submissions go to", () => {
    const { launcher, changes } = setup([appWindow(7), appWindow(8)])

    expect(launcher.configuration()).toEqual({ state: "missing", missing: "server" })
    launcher.report(8, { state: "loading" })
    launcher.report(7, { state: "missing", missing: "model" })
    expect(launcher.configuration()).toEqual({ state: "missing", missing: "model" })
    expect(changes()).toBe(2)
  })

  test("opening a session goes to the focused app window, and reports when there is none", () => {
    const open = setup([appWindow(7)])
    const none = setup([])

    expect(open.launcher.openSession({ server: "sidecar", session: "ses_child" })).toBe(true)
    expect(open.sessions).toEqual([{ server: "sidecar", session: "ses_child", window: 7 }])
    expect(none.launcher.openSession({ server: "sidecar", session: "ses_child" })).toBe(false)
  })
})
