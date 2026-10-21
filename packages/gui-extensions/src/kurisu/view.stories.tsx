import { Schema } from "effect"
import { createSignal, onCleanup, untrack } from "solid-js"
import type { RunCard } from "./agent"
import { createBlips } from "./audio/blips"
import { RunConfiguration, RunId, SubmissionId } from "./contract"
import type { DialogueEntry } from "./model"
import { defaultPack } from "./pack"
import type { Presentation } from "./presentation"
import type { NarrationPane } from "./task"
import { Stage, type StageProps } from "./view"

// Fixtures for layout review only. They show what the view renders once the character runtime and execution bridge
// supply data; nothing here is produced by a model or a backend.
const conversation: readonly DialogueEntry[] = [
  { kind: "user", id: "u1", text: "Can you explain what a race condition is?" },
  {
    kind: "character",
    id: "c1",
    segments: [
      {
        id: "c1.1",
        text: "Two operations touch the same state, and the result depends on which finishes first.",
        expression: "thinking",
      },
      { id: "c1.2", text: "Honestly, it's one of the more predictable ways to be surprised.", expression: "smug" },
    ],
  },
]

const reply: DialogueEntry = {
  kind: "character",
  id: "c2",
  segments: [
    { id: "c2.1", text: "Fine. I'll walk you through it once.", expression: "annoyed" },
    { id: "c2.2", text: "Lock the shared counter, or give each worker its own copy.", expression: "neutral" },
  ],
}

const configuration = Schema.decodeUnknownSync(RunConfiguration)({
  target: { backend: "opencode", server: "sidecar", environment: "local" },
  workspace: "E:\projects\example",
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted" },
  permissions: [{ action: "edit", resource: "*", effect: "ask" }],
})

const run = (fields: Partial<RunCard>): RunCard => ({
  run: RunId.make("krn_story"),
  submission: SubmissionId.make("ksb_story"),
  status: "running",
  observedAt: Date.UTC(2026, 9, 18, 9, 30),
  error: undefined,
  connection: "connected",
  configuration,
  divergent: [],
  session: { server: "sidecar", session: "ses_story" },
  interactions: [],
  interactionTotal: 0,
  interruption: undefined,
  interruptible: true,
  withheld: "native-busy",
  report: "pending",
  reportVersion: undefined,
  gaps: 0,
  assessed: false,
  ...fields,
})

const agent = { target: "continue" as const, configuration: { state: "ready" as const, configuration }, onTarget: () => undefined }

const character: StageProps["character"] = {
  conversations: [],
  active: undefined,
  degraded: false,
  fresh: undefined,
  hasEarlier: false,
  loadingEarlier: false,
  asset: () => undefined,
  failed: () => false,
  ensure: () => undefined,
  onAssetFailed: () => undefined,
  onSelect: () => undefined,
  onNew: () => undefined,
  onDelete: () => undefined,
  onEarlier: () => undefined,
}

// Renders the view with defaults overridden by `props`, read reactively so a story can change them.
const frame = (props: () => Partial<StageProps>) => {
  const blips = createBlips(() => ({ muted: false, volume: 0.6 }))
  const [presentation, setPresentation] = createSignal<Presentation>(untrack(() => props().presentation) ?? "vn")
  const [draft, setDraft] = createSignal("")

  onCleanup(() => blips.dispose())

  return (
      <div class="h-[560px] w-[440px]">
        <Stage
          name="Kurisu"
          draft={draft()}
          onDraft={setDraft}
          pack={defaultPack}
          connection="ready"
          mode="chat"
          switching={false}
          dialogue={[]}
          run={undefined}
          agent={undefined}
          currentSession={undefined}
          stopping={false}
          onInterrupt={() => undefined}
          report={{ state: "hidden" }}
          runSession={undefined}
          onReport={() => undefined}
          onRefreshReport={() => undefined}
          pending={undefined}
          activity={[]}
          mood={undefined}
          onRetryPending={() => Promise.resolve(undefined)}
          onDiscardPending={() => undefined}
          character={character}
          chatPending={undefined}
          onRetryChat={() => Promise.resolve(undefined)}
          onDiscardChat={() => undefined}
          onStopResponse={() => undefined}
          generating={false}
          error={undefined}
          voice={false}
          reveal="typewriter"
          muted={false}
          reducedMotion={false}
          blips={blips}
          onSubmit={() => Promise.resolve(undefined)}
          onMode={() => undefined}
          onMuted={() => undefined}
          onCommand={() => undefined}
          {...props()}
          presentation={presentation()}
          onPresentation={setPresentation}
        />
      </div>
  )
}

const story = (props: Partial<StageProps>) => ({ render: () => frame(() => props) })

export default {
  title: "Extensions/Kurisu",
  id: "extensions-kurisu",
  parameters: {
    docs: {
      description: {
        component: "The KURISU character view, as the session side panel and the Home dialog show it.",
      },
    },
  },
}

/** First open with no history. */
export const Empty = story({})

/** History shows at once and makes no sound; the portrait shows the newest segment's expression. */
export const Conversation = story({ dialogue: conversation })

/** A reply marked fresh by the controller is revealed with blips; switch to Silent mid-reveal to see it finish. */
export const Revealing = {
  render: () => {
    const [entries, setEntries] = createSignal<readonly DialogueEntry[]>(conversation)
    const [fresh, setFresh] = createSignal<string>()

    return (
      <div class="flex flex-col gap-2">
        <button
          type="button"
          class="self-start underline"
          onClick={() => {
            setEntries([...conversation, reply])
            setFresh(reply.id)
          }}
        >
          Add reply
        </button>
        {frame(() => ({ dialogue: entries(), character: { ...character, fresh: fresh() } }))}
      </div>
    )
  },
}

/** Full Voice is chosen but no voice is configured, so it falls back to Visual Novel and says so. */
export const VoiceFallback = story({ presentation: "voice", dialogue: conversation })

/** The character is generating a reply; sending waits. */
export const Generating = story({ dialogue: conversation.slice(0, 1), generating: true })

/** Agent mode with a running task: configuration, stop action, and why another message waits. */
export const AgentTask = story({ mode: "agent", agent, run: run({}) })

/** A permission waits in the routed session; the exact request is shown and answered in OpenCode's own prompt. */
export const PermissionWaiting = story({
  mode: "agent",
  agent,
  currentSession: "ses_story",
  run: run({
    status: "waiting",
    withheld: "interaction-pending",
    interactionTotal: 1,
    interactions: [
      {
        id: "per_story",
        kind: "permission",
        server: "sidecar",
        session: "ses_story",
        title: "edit",
        details: ["E:\projects\example\src\date.ts"],
        complete: true,
        role: "run",
      },
    ],
  }),
})

/** The turn ended: facts first, and no claim that the goal was met. */
export const TurnEnded = story({
  mode: "agent",
  agent,
  run: run({ status: "completed", interruptible: false, withheld: undefined, report: "ready", gaps: 1 }),
})

/**
 * The exact report explanation arrives. "Add narration" marks the text fresh, so this owner reveals it with the
 * normal typewriter and blips; a snapshot read or another window would show it at once and silently.
 */
export const FinalNarration = {
  render: () => {
    const [fresh, setFresh] = createSignal(false)

    const narration = (): NarrationPane => ({
      state: "ready",
      reason: undefined,
      text: "The tests pass, but I only read the changed file. The reported failure is not verified fixed.",
      segments: [
        { id: "narr.1", text: "The tests pass, but I only read the changed file.", expression: "thinking" },
        {
          id: "narr.2",
          text: "The reported failure is not verified fixed.",
          expression: "neutral",
        },
      ],
      fresh: fresh(),
      reportVersion: 2,
      canRequest: true,
      requesting: false,
      onRequest: () => undefined,
    })

    return (
      <div class="flex flex-col gap-2">
        <button type="button" class="self-start underline" onClick={() => setFresh(true)}>
          Add narration
        </button>
        {frame(() => ({
          mode: "agent",
          agent,
          run: run({ status: "completed", interruptible: false, withheld: undefined, report: "ready", reportVersion: 2 }),
          narration: narration(),
        }))}
      </div>
    )
  },
}

/** The connection was lost: state unknown, with when it was last seen, and no result badge. */
export const Reconnecting = story({
  connection: "reconnecting",
  mode: "agent",
  agent,
  run: run({ status: "unknown", connection: "reconnecting", interruptible: false, withheld: "not-ready" }),
  dialogue: conversation,
})

/** Agent mode before any task, with the configuration a new task would use. */
export const NewTask = story({ mode: "agent", agent: { ...agent, target: "new" } })

/** The coordinator is absent, as on the web: no mode, and text cannot be sent. */
export const Unavailable = story({ connection: "unavailable", mode: undefined, onSubmit: undefined })

/** First load before the coordinator answers. */
export const Loading = story({ connection: "loading", mode: undefined })

/** Changing the mode failed. */
export const ModeFailed = story({ error: "The mode could not be changed. Try again." })
