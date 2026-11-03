import { Schema } from "effect"
import { Ipc } from "../../sdk/core"
import { RunConfiguration, RunId, SubmissionId } from "../contract"
import { Thresholds } from "./config"
import { overlays, states } from "./states"

// The companion's own Ipc, separate from the execution contract in `kurisu/contract.ts` (owned with B and C), so the
// two evolve without touching each other. Main owns the single state machine; windows only render its view and report
// what happens on their side.

/**
 * The configuration a new task would use, as the app window that sends launcher submissions resolved it (see
 * `ResolvedConfiguration`). Companion windows have no server or project of their own, so they show this one.
 */
export const SharedConfiguration = Schema.Union([
  Schema.Struct({ state: Schema.Literal("ready"), configuration: RunConfiguration }),
  Schema.Struct({ state: Schema.Literal("loading") }),
  Schema.Struct({
    state: Schema.Literal("missing"),
    missing: Schema.Literals(["server", "workspace", "model", "invalid"]),
  }),
])

export type SharedConfiguration = typeof SharedConfiguration.Type

/** Quiet hours as settings edit them. */
export const QuietHours = Schema.Struct({
  from: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  until: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
})

/** What the settings page shows: the effective values, and whether the shortcut is registered. */
export const CompanionSettings = Schema.Struct({
  quiet: Schema.NullOr(QuietHours),
  thresholds: Thresholds,
  shortcut: Schema.String,
  /** False when another app owns the shortcut. */
  registered: Schema.Boolean,
  motion: Schema.Literals(["system", "reduce", "full"]),
})

export type CompanionSettings = typeof CompanionSettings.Type

/** The view every companion window renders: the machine's `CharacterView` plus a revision that orders updates. */
export const CompanionView = Schema.Struct({
  state: Schema.Literals(states),
  overlays: Schema.Array(Schema.Literals(overlays)),
  /** When the state began, epoch ms. */
  since: Schema.Number,
  /** The state and overlays without ambient suppression, for deliberately summoned surfaces (`CharacterView`). */
  revealed: Schema.Struct({ state: Schema.Literals(states), overlays: Schema.Array(Schema.Literals(overlays)) }),
  /** Increases with every published change. */
  revision: Schema.Number,
  /** The taskbar companion is switched on. */
  enabled: Schema.Boolean,
  /** Do-not-disturb: the character hides until it is turned off. */
  dnd: Schema.Boolean,
  /** The taskbar edge the window sits against, so the peek card opens away from it. */
  edge: Schema.Literals(["bottom", "top", "left", "right"]),
  /** The summonable companion window: hidden, the collapsed command bar, or the expanded companion. */
  launcher: Schema.Literals(["hidden", "collapsed", "expanded"]),
  /** The new-task configuration of the app window launcher submissions go to. */
  configuration: SharedConfiguration,
  /**
   * B's live narration for the active managed submission, when one exists. `ready` is available text, never speech:
   * speaking is actual audio playback in a later voice milestone.
   */
  narration: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["idle", "pending", "ready", "skipped", "failed", "invalidated"]),
      text: Schema.optional(Schema.String.check(Schema.isMaxLength(12_000))),
      expression: Schema.optional(Schema.String),
      run: Schema.optional(RunId),
      submission: Schema.optional(SubmissionId),
    }),
  ),
  /** The companion's settings, as the settings page edits them. */
  settings: CompanionSettings,
})

export type CompanionView = typeof CompanionView.Type

/** The user's companion choices, stored by main. Later additions are optional, so stored values from before stay valid. */
export const CompanionPrefs = Schema.Struct({
  enabled: Schema.Boolean,
  dnd: Schema.Boolean,
  /** Quiet hours (local hours, `until` exclusive, may wrap midnight): the character hides as with do-not-disturb. */
  quiet: Schema.optional(
    Schema.Struct({
      from: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
      until: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
    }),
  ),
  /** The state machine's thresholds (SPEC.md §2: "all thresholds live in config"); defaults when absent. */
  thresholds: Schema.optional(Thresholds),
  /** Where the user dragged the taskbar character (its window's top-left, DIPs); the taskbar corner when absent. */
  position: Schema.optional(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
  /** The summon shortcut as an Electron accelerator; the default when absent. */
  shortcut: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  /** Reduced motion for companion windows: follow the system, always reduce, or never. */
  motion: Schema.optional(Schema.Literals(["system", "reduce", "full"])),
})

export type CompanionPrefs = typeof CompanionPrefs.Type

/** On by default, with do-not-disturb off. */
export const companionDefaults: CompanionPrefs = { enabled: true, dnd: false }

/** Events a window may report. Everything else comes from main's own sources (execution, system pollers). */
export const WindowEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literals([
      "USER_INPUT",
      "LISTENING_START",
      "LISTENING_END",
      "SPEAKING_START",
      "SPEAKING_END",
      "NOTICED",
    ]),
  }),
  Schema.Struct({ type: Schema.Literal("PRESENCE"), away: Schema.Boolean }),
])

export type WindowEvent = typeof WindowEvent.Type

/** Text the summonable companion sends; one instruction, bounded like a pasted prompt. */
export const LauncherText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000))

/**
 * A launcher submission: the text and the task it goes to (continue `run`, or a new task), as chosen in the companion
 * window, so the app window that sends it does not substitute its own selection.
 */
export const LauncherSubmission = Schema.Struct({
  text: LauncherText,
  target: Schema.Literals(["continue", "new"]),
  run: Schema.optional(RunId),
})

export type LauncherSubmission = typeof LauncherSubmission.Type

/** A launcher submission main forwards to an app window, which submits it through its own submitter. */
export const Forwarded = Schema.Struct({ id: Schema.String, ...LauncherSubmission.fields })

export type Forwarded = typeof Forwarded.Type

/** The answer to a launcher submission: a message when it was not accepted, else null; and the run it went to. */
export const LauncherReply = Schema.Struct({ message: Schema.NullOr(Schema.String), run: Schema.NullOr(RunId) })

export type LauncherReply = typeof LauncherReply.Type

/** What a companion surface asks the app's main window to open. */
export const OpenRequest = Schema.Literals(["full", "settings", "opencode-settings"])

export type OpenRequest = typeof OpenRequest.Type

/** A window position on the desktop, in DIPs. */
export const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number })

export type Point = typeof Point.Type

/** The companion bridge between KURISU's main coordinator and its windows (SPEC.md §3.1, PROGRESS.md 2b). */
export const KurisuCompanion = Ipc.define({
  id: "kurisu.companion",
  state: CompanionView,
  methods: {
    /**
     * The pointer entered (`true`) or left (`false`) the character's hit area in the calling companion window; outside
     * it, clicks pass through to whatever is below.
     */
    pointer: { input: Schema.Boolean },
    /** Shows the companion's context menu at the pointer, over the calling companion window. */
    menu: {},
    /** Opens OpenCode's full settings in its main window. */
    openSettings: {},
    /** Moves using the native cursor minus the fixed grab point inside the renderer (CSS pixels). Not saved. */
    move: { input: Point },
    /** Drops using the native cursor minus the grab point (CSS pixels), then keeps the window on screen and saves. */
    moved: { input: Point },
    /** Reports a window-side event to the state machine. */
    input: { input: WindowEvent },
    /** Switches the taskbar companion on or off; saved. */
    setEnabled: { input: Schema.Boolean },
    /** Turns do-not-disturb on or off; saved. */
    setDnd: { input: Schema.Boolean },
    /** Shows the summonable companion collapsed and focused on the display under the pointer. */
    summon: {},
    /** Hides the summonable companion; work continues. */
    dismiss: {},
    /** Grows the summonable companion to its expanded size. */
    expand: {},
    /** Shrinks it back to the command bar. */
    collapse: {},
    /**
     * Sends launcher text as an Agent-mode submission. Main forwards it to the last focused app window, whose
     * submitter is the same one the panel uses, and returns that window's answer.
     */
    submit: { input: LauncherSubmission, output: LauncherReply },
    /** An app window's answer to a forwarded submission. */
    answer: { input: Schema.Struct({ id: Schema.String, ...LauncherReply.fields }) },
    /** An app window reports the configuration a new task would use there (see `SharedConfiguration`). */
    configuration: { input: SharedConfiguration },
    /** Sets or clears quiet hours; saved, applied at once. */
    setQuiet: { input: Schema.NullOr(QuietHours) },
    /** Sets the thresholds, or resets them to the defaults with null; saved, applied at once. */
    setThresholds: { input: Schema.NullOr(Thresholds) },
    /**
     * Changes the summon shortcut (an Electron accelerator). Saved only when it registers; otherwise the previous one
     * stays. Returns whether the new one registered.
     */
    setShortcut: { input: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)), output: Schema.Boolean },
    /** Sets reduced motion for companion windows; saved. */
    setMotion: { input: Schema.Literals(["system", "reduce", "full"]) },
    /** Opens OpenCode's full interface on a session in the last focused app window ("technical details"). */
    openSession: { input: Schema.Struct({ server: Schema.String, session: Schema.String }), output: Schema.Boolean },
  },
  events: {
    /** Sent to the last focused main window: open KURISU's full view or its settings there. */
    open: OpenRequest,
    /** Sent to one app window: submit this launcher text and `answer` with its id. */
    forward: Forwarded,
    /** Sent to one app window: show this session (`Sessions.open`). */
    session: Schema.Struct({ server: Schema.String, session: Schema.String }),
  },
})
