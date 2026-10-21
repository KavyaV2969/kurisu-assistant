import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  Assessment,
  ExecutionLimits,
  ExecutionSnapshot,
  GetCharacterAssetReply,
  Interaction,
  Kurisu,
  ListCharacterPacksReply,
  Observation,
  Report,
  SelectCharacterPackReply,
  SubmitReply,
  SubmitRequest,
} from "./contract"

// Fixtures are the wire (encoded) shapes A, B and C exchange, typed only by this contract. Decoding them is the
// representability check; re-encoding through JSON is what crossing the Electron Ipc does to a payload.
const roundTrip = <A, I>(schema: Schema.Codec<A, I>, encoded: I) => {
  const value = Schema.decodeUnknownSync(schema)(encoded)
  const wire: unknown = JSON.parse(JSON.stringify(Schema.encodeSync(schema)(value)))
  expect(Schema.decodeUnknownSync(schema)(wire)).toEqual(value)

  return value
}

const server = "sidecar"

const session = "ses_2f0c1a9e3ffeRun0000000001"

const child = "ses_2f0c1a9e3ffeChild00000001"

const prompt = "msg_kurisu_0001"

const assistant = "msg_14e222f82001ffbcuz4MEPUF"

const configuration = {
  target: { backend: "opencode", server, environment: "local" },
  workspace: "C:\\work\\game",
  agent: "build",
  model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" },
  permissions: [{ action: "edit", resource: "*", effect: "ask" }],
} satisfies (typeof SubmitRequest.Encoded & { kind: "new-run" })["configuration"]

const newRun = {
  kind: "new-run",
  submissionKey: "compose-7f3a",
  instruction: "Fix the failing build",
  context: [
    { source: "user", content: { text: "The build fails after the last pull.", complete: true } },
    {
      source: "conversation",
      conversation: "conv_1",
      message: "turn_4",
      speaker: "character",
      content: { text: "Maybe it is the lockfile.", complete: true },
    },
    {
      source: "native",
      ref: { server, session, message: assistant },
      content: { text: "Build failed", complete: false },
    },
    {
      source: "file",
      location: "C:\\work\\game\\build.log",
      range: { start: 10, end: 40 },
      content: { text: "error", complete: true },
    },
  ],
  configuration,
} satisfies typeof SubmitRequest.Encoded

const continuation = {
  kind: "continue-run",
  submissionKey: "compose-7f3b",
  run: "krn_01",
  instruction: "Now run the tests",
  context: [],
} satisfies typeof SubmitRequest.Encoded

const association = { task: "ktk_01", run: "krn_01" }

const pendingPermission = {
  kind: "permission",
  server,
  session,
  request: "per_14e222fcf001EHH1cUd8sGaLDh",
  action: "edit",
  resources: ["src/build.ts"],
  tool: { server, session, message: assistant, call: "call_1" },
  attribution: { session, role: "run", certainty: "exact" },
  status: { state: "pending", since: 1_000 },
  observedAt: 1_000,
  complete: true,
} satisfies typeof Interaction.Encoded

const snapshot = {
  revision: 3,
  at: 1_000,
  ...association,
  native: { server, session },
  requested: configuration,
  preparation: { state: "ready", at: 800 },
  submission: {
    id: "ksb_01",
    key: "compose-7f3a",
    prompt,
    admission: { state: "dispatching", at: 900 },
    delivery: { state: "delivered", at: 950, source: "event" },
  },
  execution: { state: "running", since: 940, lastObservedAt: 1_000 },
  connection: { state: "connected", since: 100 },
  observation: {
    readiness: "ready",
    reconciliation: { state: "current", at: 990 },
    origin: "managed",
    pendingInput: 0,
    eligibility: { state: "withheld", reason: "submission-unresolved" },
  },
  interactions: [pendingPermission],
  interactionTotal: 1,
  report: { state: "none" },
  gaps: [],
  assessment: { state: "unassessed" },
} satisfies typeof ExecutionSnapshot.Encoded

const observationBase = {
  revision: 3,
  at: 1_000,
  association: { ...association, submission: "ksb_01", certainty: "exact" },
  source: { server, session, event: "evt_14e223692001wa0NtsaiwWXoyO", seq: 9 },
  attribution: { session, role: "run", certainty: "exact" },
  activity: "continuing",
  delivery: "live",
  origin: "external",
} as const

describe("submission requests", () => {
  test("new-run and continuation requests decode and survive the wire", () => {
    expect(roundTrip(SubmitRequest, newRun).kind).toBe("new-run")
    expect(roundTrip(SubmitRequest, continuation).kind).toBe("continue-run")
  })

  test("rejects missing identity and missing or partial new-run configuration", () => {
    const { submissionKey: _key, ...withoutKey } = newRun
    expect(Schema.decodeUnknownExit(SubmitRequest)(withoutKey)._tag).toBe("Failure")
    const { run: _run, ...withoutRun } = continuation
    expect(Schema.decodeUnknownExit(SubmitRequest)(withoutRun)._tag).toBe("Failure")
    const { configuration: _configuration, ...withoutConfiguration } = newRun
    expect(Schema.decodeUnknownExit(SubmitRequest)(withoutConfiguration)._tag).toBe("Failure")
    const { permissions: _permissions, ...partial } = configuration
    expect(Schema.decodeUnknownExit(SubmitRequest)({ ...newRun, configuration: partial })._tag).toBe("Failure")
    expect(
      Schema.decodeUnknownExit(SubmitRequest)({ ...newRun, configuration: { ...configuration, workspace: undefined } })
        ._tag,
    ).toBe("Failure")
  })

  test("a continuation cannot replace any part of the recorded configuration", () => {
    expect(Schema.decodeUnknownExit(SubmitRequest)({ ...continuation, configuration })._tag).toBe("Failure")

    for (const [field, value] of Object.entries(configuration))
      expect(Schema.decodeUnknownExit(SubmitRequest)({ ...continuation, [field]: value })._tag).toBe("Failure")
  })

  test("context keeps provenance and bounds", () => {
    expect(
      Schema.decodeUnknownExit(SubmitRequest)({
        ...newRun,
        context: [{ content: { text: "no source", complete: true } }],
      })._tag,
    ).toBe("Failure")
    expect(
      Schema.decodeUnknownExit(SubmitRequest)({ ...newRun, instruction: "x".repeat(ExecutionLimits.instruction + 1) })
        ._tag,
    ).toBe("Failure")
    expect(
      Schema.decodeUnknownExit(SubmitRequest)({
        ...newRun,
        context: Array.from({ length: ExecutionLimits.contextEntries + 1 }, () => newRun.context[0]),
      })._tag,
    ).toBe("Failure")
  })

  test("a repeated key reply is distinguishable and still carries the original identities", () => {
    const reply = roundTrip(SubmitReply, {
      result: "recorded",
      ...association,
      submission: "ksb_01",
      prompt,
      admission: { state: "uncertain", at: 1_200, reason: "acknowledgement-lost" },
      duplicate: true,
    })

    expect(reply.result === "recorded" && reply.duplicate).toBe(true)
    expect(Schema.decodeUnknownExit(SubmitReply)({ result: "rejected", reason: "retry-with-new-id" })._tag).toBe(
      "Failure",
    )
  })
})

describe("execution snapshot", () => {
  test("delivery observed before the submit reply leaves admission independent of delivery and execution", () => {
    const value = roundTrip(ExecutionSnapshot, snapshot)
    expect([value.submission?.admission.state, value.submission?.delivery.state, value.execution.state]).toEqual([
      "dispatching",
      "delivered",
      "running",
    ])
  })

  test("connection loss keeps the last observation while the current execution is unknown", () => {
    const value = roundTrip(ExecutionSnapshot, {
      ...snapshot,
      revision: 4,
      connection: { state: "disconnected", since: 1_100, lastConnectedAt: 1_090 },
      execution: {
        state: "unknown",
        since: 1_100,
        lastObservedAt: 1_000,
        lastObserved: "running",
        reason: "disconnected",
      },
    })

    expect(value.execution).toEqual({
      state: "unknown",
      since: 1_100,
      lastObservedAt: 1_000,
      lastObserved: "running",
      reason: "disconnected",
    })
  })

  test("interactions keep distinct request identities and owning sessions", () => {
    const { tool: _tool, ...withoutTool } = pendingPermission

    const childPermission = {
      ...withoutTool,
      session: child,
      request: "per_14e223684001CpkJBU2Vr3bT1y",
      attribution: { session: child, role: "child", parent: session, certainty: "exact" },
    } satisfies typeof Interaction.Encoded

    const question = {
      kind: "question",
      server,
      session,
      form: "frm_01",
      title: "Questions",
      questions: [
        {
          key: "q0",
          question: "Which branch should I use?",
          options: [{ value: "main", label: "main" }],
          multiple: false,
        },
      ],
      attribution: { session, role: "run", certainty: "exact" },
      status: { state: "pending", since: 1_010 },
      observedAt: 1_010,
      complete: true,
    } satisfies typeof Interaction.Encoded

    const value = roundTrip(ExecutionSnapshot, {
      ...snapshot,
      interactions: [pendingPermission, childPermission, question],
    })

    expect<unknown>(
      value.interactions.map((item) => [
        item.kind,
        item.session,
        item.kind === "permission" ? item.request : item.form,
      ]),
    ).toEqual([
      ["permission", session, pendingPermission.request],
      ["permission", child, childPermission.request],
      ["question", session, "frm_01"],
    ])
  })

  test("a vanished interaction is no longer pending without inventing a decision", () => {
    const gone = roundTrip(Interaction, {
      ...pendingPermission,
      status: { state: "gone", at: 1_300, disposition: "unknown" },
    })

    expect(gone.status).toEqual({ state: "gone", at: 1_300, disposition: "unknown" })
    expect(
      Schema.decodeUnknownExit(Interaction)({
        ...pendingPermission,
        status: { state: "gone", at: 1_300, disposition: "allowed-once" },
      })._tag,
    ).toBe("Failure")
  })
})

describe("observations", () => {
  test("tool summaries are optional, bounded and preserve truncation across IPC", () => {
    const tool = {
      ...observationBase,
      kind: "tool",
      id: "kob_summary",
      tool: { server, session, message: assistant, call: "call_1" },
      name: "shell",
      phase: "called",
    } as const

    expect(roundTrip(Observation, tool).kind).toBe("tool")
    expect(
      roundTrip(Observation, {
        ...tool,
        summary: { text: "x".repeat(ExecutionLimits.label), complete: false, total: 600 },
      }),
    ).toMatchObject({ summary: { complete: false, total: 600 } })
    expect(
      Schema.decodeUnknownExit(Observation)({
        ...tool,
        summary: { text: "x".repeat(ExecutionLimits.label + 1), complete: true },
      })._tag,
    ).toBe("Failure")
  })

  test("parent and child activity stay distinguishable", () => {
    const parent = roundTrip(Observation, {
      kind: "tool",
      id: "kob_01",
      tool: { server, session, message: assistant, call: "call_1" },
      name: "subagent",
      phase: "called",
      ...observationBase,
    })

    const nested = roundTrip(Observation, {
      kind: "commentary",
      id: "kob_02",
      message: "msg_child_0001",
      ordinal: 0,
      range: { start: 0, end: 18 },
      phase: "partial",
      content: { text: "Reading build.ts…", complete: false },
      ...observationBase,
      source: { server, session: child },
      attribution: { session: child, role: "child", parent: session, certainty: "exact" },
    })

    expect<unknown>([parent.attribution.role, nested.attribution.role, nested.attribution.parent]).toEqual([
      "run",
      "child",
      session,
    ])
  })

  test("recovered activity after a restart notice keeps the run and records what was missed", () => {
    const notice = roundTrip(Observation, {
      kind: "recovery",
      id: "kob_03",
      change: "restart-notice",
      notice: "msg_14e239a230014tFpe6xkn1mVxh",
      ...observationBase,
      revision: 7,
      activity: "continuing",
    })

    const resumed = roundTrip(Observation, {
      kind: "recovery",
      id: "kob_04",
      change: "resumed",
      gap: { source: "event-stream", description: "Resumed busy period started before the subscription", until: 2_000 },
      ...observationBase,
      revision: 8,
      association: { ...observationBase.association, certainty: "ambiguous" },
    })

    expect<unknown>([notice.association.run, resumed.association.run, resumed.association.certainty]).toEqual([
      "krn_01",
      "krn_01",
      "ambiguous",
    ])
    expect(resumed.kind === "recovery" && resumed.gap?.source).toBe("event-stream")
  })
})

describe("payload byte budget", () => {
  // Three UTF-8 bytes per code unit: field limits count code units, the Ipc limit counts bytes.
  const wide = (length: number) => "あ".repeat(length)
  const entry = (length: number) => ({ source: "user", content: { text: wide(length), complete: true } }) as const
  const bytes = <T>(value: T) => new TextEncoder().encode(JSON.stringify(value)).byteLength

  test("rejects a request whose fields are each in bounds but whose encoding exceeds 1 MiB", () => {
    const request = {
      ...newRun,
      context: Array.from({ length: ExecutionLimits.contextEntries }, () => entry(ExecutionLimits.contextText)),
    }

    expect(bytes(request)).toBeGreaterThan(ExecutionLimits.payloadBytes)
    expect(Schema.decodeUnknownExit(SubmitRequest)(request)._tag).toBe("Failure")
  })

  test("accepts large Unicode input that fits and never truncates it", () => {
    const request = { ...newRun, context: Array.from({ length: 4 }, () => entry(ExecutionLimits.contextText)) }
    const value = roundTrip(SubmitRequest, request)
    expect(value.context.map((item) => item.content.text.length)).toEqual(Array(4).fill(ExecutionLimits.contextText))
  })

  test("counts nested collections in replies as well as requests", () => {
    const tool = (call: number) => ({
      ref: { server, session, message: assistant, call: `call_${call}` },
      name: "shell",
      status: "succeeded",
      excerpt: { text: wide(ExecutionLimits.excerpt), complete: false },
      attribution: { session, role: "run", certainty: "exact" },
    })

    const oversized = {
      id: "krp_02",
      version: 1,
      at: 1,
      ...association,
      submission: "ksb_01",
      revision: 1,
      responses: [],
      tools: Array.from({ length: ExecutionLimits.list }, (_, index) => tool(index)),
      changes: [],
      verification: [],
      agentAssessment: [],
      outstanding: [],
      residual: { state: "unknown", items: [] },
      gaps: [],
      complete: false,
      assessment: { state: "unassessed" },
    }

    expect(Schema.decodeUnknownExit(Report)(oversized)._tag).toBe("Failure")
    expect(Schema.decodeUnknownExit(Report)({ ...oversized, tools: oversized.tools.slice(0, 8) })._tag).toBe("Success")
  })
})

describe("report and assessment", () => {
  const report = {
    id: "krp_01",
    version: 2,
    at: 2_100,
    ...association,
    submission: "ksb_01",
    revision: 9,
    end: { reason: { kind: "completed" }, ref: { server, session, event: "evt_14e223d6d001KgO1Vc7exeqcAP", seq: 17 } },
    responses: [{ server, session, message: assistant }],
    tools: [
      {
        ref: { server, session, message: assistant, call: "call_1" },
        name: "write",
        status: "succeeded",
        excerpt: { text: "Wrote file", complete: false, total: 90_000 },
        attribution: { session, role: "run", certainty: "exact" },
      },
    ],
    changes: [
      {
        step: { server, session, message: assistant },
        files: ["src/build.ts"],
        complete: true,
        attribution: "agent-step",
      },
    ],
    verification: [],
    agentAssessment: [
      { ref: { server, session, message: assistant }, excerpt: { text: "The build should pass now.", complete: true } },
    ],
    outstanding: [],
    residual: { state: "unknown", items: [] },
    gaps: [{ source: "interaction-disposition", description: "Permission request vanished after restart" }],
    complete: false,
    assessment: { state: "unassessed" },
  } satisfies typeof Report.Encoded

  test("an empty successful busy period cannot express verified success", () => {
    expect(Schema.decodeUnknownExit(Assessment)({ state: "verified-success", criteria: [], evidence: [] })._tag).toBe(
      "Failure",
    )
    expect(
      Schema.decodeUnknownExit(Assessment)({ state: "verified-success", criteria: ["Build passes"], evidence: [] })
        ._tag,
    ).toBe("Failure")
    expect(roundTrip(Report, report).assessment).toEqual({ state: "unassessed" })
  })

  test("report revisions and incomplete evidence survive serialization", () => {
    const value = roundTrip(Report, report)
    expect([
      value.version,
      value.revision,
      value.complete,
      value.tools[0]?.excerpt?.complete,
      value.gaps.length,
    ]).toEqual([2, 9, false, false, 1])
  })
})

test("the lifecycle example in execution-contract.md is representable", () => {
  const steps = [
    snapshot,
    {
      ...snapshot,
      revision: 4,
      connection: { state: "disconnected", since: 1_100, lastConnectedAt: 1_090 },
      execution: {
        state: "unknown",
        since: 1_100,
        lastObservedAt: 1_000,
        lastObserved: "running",
        reason: "disconnected",
      },
    },
    {
      ...snapshot,
      revision: 5,
      at: 2_050,
      submission: { ...snapshot.submission, admission: { state: "accepted", at: 2_050, source: "snapshot" } },
      connection: { state: "connected", since: 2_040, lastConnectedAt: 2_040 },
      execution: { state: "ended", at: 1_900, lastObservedAt: 2_050, end: { kind: "completed" } },
      interactions: [{ ...pendingPermission, status: { state: "gone", at: 2_050, disposition: "unknown" } }],
      report: { state: "incomplete", report: "krp_01", version: 1 },
      gaps: [
        { source: "event-stream", description: "Disconnected; events not received", from: 1_100, until: 2_040 },
        { source: "interaction-disposition", description: "Permission left the pending set unobserved" },
      ],
    },
  ] satisfies ReadonlyArray<typeof ExecutionSnapshot.Encoded>

  const decoded = steps.map((step) => roundTrip(ExecutionSnapshot, step))
  expect(decoded.map((step) => step.execution.state)).toEqual(["running", "unknown", "ended"])
})

test("character pack selection round-trips as a tagged reply", () => {
  expect(
    roundTrip(SelectCharacterPackReply, {
      result: "selected",
      config: {
        providerID: "luna",
        modelID: "luna-chat",
        pack: { id: "kurisu", version: "0.1.0" },
        revision: 2,
      },
    }),
  ).toMatchObject({ result: "selected", config: { pack: { id: "kurisu", version: "0.1.0" } } })

  expect(roundTrip(SelectCharacterPackReply, { result: "rejected", reason: "pack-ambiguous" })).toEqual({
    result: "rejected",
    reason: "pack-ambiguous",
  })
})

test("character pack listing carries the selection, availability and truncation", () => {
  const listed = roundTrip(ListCharacterPacksReply, {
    packs: [
      {
        id: "kurisu",
        name: "Kurisu",
        version: "0.1.0",
        available: true,
        expressions: ["neutral", "smile"],
        fallbackExpression: "neutral",
        promptReadiness: { core: true, chat: true, live: true, final: false },
        assetAvailability: "placeholder",
      },
    ],
    selected: { id: "kurisu", version: "0.1.0" },
    truncated: false,
  })

  expect(listed.packs[0]?.available).toBe(true)
  expect(listed.packs[0]?.expressions).toEqual(["neutral", "smile"])
  expect(listed.packs[0]?.fallbackExpression).toBe("neutral")
  expect(listed.packs[0]?.promptReadiness).toEqual({ core: true, chat: true, live: true, final: false })
  expect(listed.packs[0]?.assetAvailability).toBe("placeholder")
  expect(listed.selected).toEqual({ id: "kurisu", version: "0.1.0" })
  expect(listed.truncated).toBe(false)
})

test("a character asset reply carries bounded PNG bytes or a fallback expression", () => {
  expect(
    roundTrip(GetCharacterAssetReply, {
      result: "available",
      mimeType: "image/png",
      data: "iVBORw0KGgo=",
      bytes: 8,
      width: 1,
      height: 1,
    }),
  ).toMatchObject({ result: "available", mimeType: "image/png", width: 1, height: 1 })

  expect(
    roundTrip(GetCharacterAssetReply, {
      result: "unavailable",
      reason: "unknown-expression",
      fallbackExpression: "neutral",
    }),
  ).toEqual({ result: "unavailable", reason: "unknown-expression", fallbackExpression: "neutral" })
})

test("the live Kurisu Ipc exposes only its working operations", () => {
  expect(Object.keys(Kurisu.spec.methods)).toEqual([
    "getAgentPreferences",
    "setAgentPreferences",
    "listAgentChoices",
    "chooseWorkspaceFolder",
    "openAgentSettings",
    "closeAgentSettings",
    "submit",
    "interrupt",
    "answerInteraction",
    "getReport",
    "mode",
    "setMode",
    "getCharacterConfig",
    "setCharacterConfig",
    "getCharacterCapabilities",
    "getCharacterSettings",
    "setCharacterSettings",
    "getCharacterUsage",
    "listCharacterModels",
    "setCharacterProviderKey",
    "listCharacterPacks",
    "selectCharacterPack",
    "getCharacterAsset",
    "listCharacterMemory",
    "upsertCharacterPreference",
    "rememberCharacterFact",
    "deleteCharacterMemory",
    "pinCharacterReport",
    "unpinCharacterReport",
    "listCharacterConversations",
    "getCharacterConversation",
    "createCharacterConversation",
    "selectCharacterConversation",
    "deleteCharacterConversation",
    "submitCharacterChat",
    "beginCharacterSend",
    "confirmCharacterSend",
    "abandonCharacterSend",
    "getCharacterPendingSend",
    "cancelCharacterGeneration",
    "claimCharacterPresentation",
    "releaseCharacterPresentation",
    "getCharacterNarration",
    "requestCharacterNarration",
    "inspectServer",
    "listRuns",
    "getExecution",
    "reconcile",
    "getActivity",
  ])
  expect(Object.keys(Kurisu.spec.events)).toEqual([
    "agentPreferencesChanged",
    "executionChanged",
    "observation",
    "characterGenerationChanged",
    "characterDialogue",
    "characterConfigChanged",
    "characterConversationsChanged",
    "characterPresentationChanged",
    "characterMemoryChanged",
    "characterNarrationChanged",
  ])
})
