import { Schema } from "effect"
import { Ipc } from "../../sdk/core"
import { overlays, states } from "./states"

// The companion's own Ipc, separate from the execution contract in `kurisu/contract.ts` (owned with B and C), so the
// two evolve without touching each other. Main owns the single state machine; windows only render its view and report
// what happens on their side.

/** The view every companion window renders: the machine's `CharacterView` plus a revision that orders updates. */
export const CompanionView = Schema.Struct({
  state: Schema.Literals(states),
  overlays: Schema.Array(Schema.Literals(overlays)),
  /** When the state began, epoch ms. */
  since: Schema.Number,
  /** Increases with every published change. */
  revision: Schema.Number,
  /** The taskbar companion is switched on. */
  enabled: Schema.Boolean,
  /** Do-not-disturb: the character hides until it is turned off. */
  dnd: Schema.Boolean,
  /** The taskbar edge the window sits against, so the peek card opens away from it. */
  edge: Schema.Literals(["bottom", "top", "left", "right"]),
})

export type CompanionView = typeof CompanionView.Type

/** The user's companion choices, stored by main. */
export const CompanionPrefs = Schema.Struct({ enabled: Schema.Boolean, dnd: Schema.Boolean })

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

/** What a companion surface asks the app's main window to open. */
export const OpenRequest = Schema.Literals(["full", "settings"])

export type OpenRequest = typeof OpenRequest.Type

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
    /** Shows the companion's context menu at the pointer. */
    menu: {},
    /** Reports a window-side event to the state machine. */
    input: { input: WindowEvent },
    /** Switches the taskbar companion on or off; saved. */
    setEnabled: { input: Schema.Boolean },
    /** Turns do-not-disturb on or off; saved. */
    setDnd: { input: Schema.Boolean },
  },
  events: {
    /** Sent to the last focused main window: open KURISU's full view or its settings there. */
    open: OpenRequest,
  },
})
