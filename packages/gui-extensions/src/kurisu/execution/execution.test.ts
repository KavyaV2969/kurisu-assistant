import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from "bun:test"
import { Schema } from "effect"
import { SessionNotFoundError, UnauthorizedError } from "@opencode/protocol/errors"
import { SessionID } from "@opencode/schema/session-id"
import type { Persisted } from "../../sdk/core"
import {
  ExecutionLimits,
  Kurisu,
  RunConfiguration,
  TaskId,
  type ExecutionSnapshot,
  type Observation,
} from "../contract"
import { createExecution } from "./execution"

// A stand-in OpenCode service on a loopback port. The execution owner talks to it through the real public promise
// client, so requests, statuses and bodies cross an actual HTTP boundary. It implements only the read and create
// routes this milestone may call and records every request, so a test can prove nothing else was sent.

const credential = "Basic b3BlbmNvZGU6c2VjcmV0LXRlc3QtcGFzc3dvcmQ="

type Stored = {
  id: string
  agent?: string
  model?: { providerID: string; id: string; variant?: string }
  permissions?: ReadonlyArray<{ action: string; resource: string; effect: string }>
  location: { directory: string }
  projectID: string
  created: number
}

type CreateBody = Omit<Stored, "projectID" | "created">

// The package preloads a DOM (happydom.ts) for window code. This is main-process code, which has no DOM: run it on
// the runtime's own fetch, Response, Headers and AbortSignal, as Electron's main process does.
beforeAll(() => GlobalRegistrator.unregister())

afterAll(() => GlobalRegistrator.register())

const services: Array<{ stop: () => void }> = []

// Owners now observe the runs they verify; each test disposes them as the extension would.
const lifetimes: AbortController[] = []

afterEach(() => {
  lifetimes.splice(0).forEach((lifetime) => lifetime.abort())
  services.splice(0).forEach((service) => service.stop())
})

/** A wire event the stand-in streams; builders below fill in the rest of each event's shape. */
type Wire = { readonly id: string; readonly type: string; readonly data?: object }

const service = (
  options: {
    info?: object
    onCreate?: (body: CreateBody) => Promise<Response | undefined>
    /** The credential this service accepts; tests change it to model a rotated password. */
    credential?: string
    /** Sent right after `server.connected` on every new stream, in the same write. */
    onConnect?: () => Wire[]
  } = {},
) => {
  const sessions = new Map<string, Stored & { parentID?: string }>()
  const active = new Set<string>()
  const inbox = new Map<string, string[]>()
  const messages = new Map<string, object[]>()
  const permissions = new Map<string, object[]>()
  const forms = new Map<string, object[]>()
  const requests: string[] = []
  const created: CreateBody[] = []

  const streams = new Set<{
    send: (events: Wire[]) => void
    raw: (frame: string) => void
    close: () => void
    credential: string
  }>()

  const control = {
    credential: options.credential ?? credential,
    /** Answers session reads with 503 while set: a transient failure. */
    failReads: false,
    /** Refuses event-stream connections with 503 while set: a service that is restarting. */
    failEvents: false,
    /** Message-list answers wait for this: replacing it with a pending promise models a snapshot that arrives late. */
    hold: Promise.resolve(),
  }

  // Declared errors are encoded from the protocol's own error classes, as the real server does.
  const unauthorized = () =>
    Response.json(Schema.encodeSync(UnauthorizedError)(new UnauthorizedError({ message: "Unauthorized" })), {
      status: 401,
    })

  const notFound = (sessionID: string) =>
    Response.json(
      Schema.encodeSync(SessionNotFoundError)(new SessionNotFoundError({ sessionID, message: "Session not found" })),
      { status: 404 },
    )

  const info = (stored: Stored & { parentID?: string }) => ({
    id: stored.id,
    projectID: stored.projectID,
    parentID: stored.parentID,
    agent: stored.agent,
    model: stored.model,
    permissions: stored.permissions,
    location: stored.location,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: stored.created, updated: stored.created },
  })

  const events = (authorization: string) => {
    const encoder = new TextEncoder()

    let entry:
      | { send: (events: Wire[]) => void; raw: (frame: string) => void; close: () => void; credential: string }
      | undefined

    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        entry = {
          credential: authorization,
          send: (items) =>
            stream.enqueue(encoder.encode(items.map((item) => `data: ${JSON.stringify(item)}\n\n`).join(""))),
          raw: (frame) => stream.enqueue(encoder.encode(frame)),
          close: () => stream.close(),
        }
        streams.add(entry)
        entry.send([{ id: id("evt"), type: "server.connected", data: {} }, ...(options.onConnect?.() ?? [])])
      },
      cancel() {
        if (entry) streams.delete(entry)
      },
    })

    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url)
      requests.push(`${request.method} ${url.pathname}`)
      const authorization = request.headers.get("authorization") ?? ""

      if (authorization !== control.credential) return unauthorized()

      if (url.pathname === "/api/event")
        return control.failEvents ? new Response("starting", { status: 503 }) : events(authorization)

      if (url.pathname === "/api/info")
        return Response.json(options.info ?? { version: "2.0.32", pid: 42, urls: [url.origin], paths: { tmp: "/tmp" } })

      if (url.pathname === "/api/session/active")
        return Response.json({ data: Object.fromEntries([...active].map((id) => [id, { type: "running" }])) })

      if (request.method === "GET" && url.pathname === "/api/session") {
        const parent = url.searchParams.get("parentID")
        const children = [...sessions.values()].filter((item) => item.parentID === parent)

        return Response.json({ data: children.map(info), cursor: {} })
      }

      if (request.method === "POST" && url.pathname === "/api/session") {
        const body: CreateBody = await request.json()
        created.push(body)

        // Same-ID creation returns the existing session and ignores the new configuration, as Core does. The session
        // commits before the reply, so a reply that never arrives can still leave it behind.
        // Session info reports an absent model variant as "default", as Core's projection does.
        const model = body.model && { ...body.model, variant: body.model.variant ?? "default" }

        if (!sessions.has(body.id))
          sessions.set(body.id, { ...body, model, projectID: "prj_stub", created: 1_700_000_000_000 })
        const held = await options.onCreate?.(body)
        const stored = sessions.get(body.id)

        if (held || !stored) return held ?? new Response("not created", { status: 500 })

        return Response.json({ data: info(stored) })
      }

      const match = url.pathname.match(/^\/api\/session\/([^/]+)(\/[a-z]+)?$/)
      const stored = match ? sessions.get(match[1]) : undefined

      if (match && control.failReads) return new Response("unavailable", { status: 503 })

      if (match && !stored) return notFound(match[1])

      if (match && stored && match[2] === "/inbox")
        return Response.json({ data: (inbox.get(stored.id) ?? []).map((id) => ({ id })) })

      if (match && stored && match[2] === "/permission")
        return Response.json({ data: permissions.get(stored.id) ?? [] })

      if (match && stored && match[2] === "/form") return Response.json({ data: forms.get(stored.id) ?? [] })

      if (match && stored && match[2] === "/message") {
        await control.hold
        // Newest first, as `order: "desc"` asks.
        const list = [...(messages.get(stored.id) ?? [])].reverse()

        return Response.json({ data: list, cursor: {} })
      }

      if (match && stored && request.method === "GET" && !match[2]) return Response.json({ data: info(stored) })

      return new Response("not part of the stand-in", { status: 500 })
    },
  })

  services.push({
    stop: () => {
      streams.forEach((stream) => stream.close())
      server.stop(true)
    },
  })

  return {
    url: `http://127.0.0.1:${server.port}`,
    sessions,
    active,
    inbox,
    messages,
    permissions,
    forms,
    requests,
    created,
    control,
    streams,
    /** Sends events to every open stream. */
    push: (...items: Wire[]) => streams.forEach((stream) => stream.send(items)),
    /** Ends every open stream cleanly. */
    end: () =>
      [...streams].forEach((stream) => {
        streams.delete(stream)
        stream.close()
      }),
    /** Sends a frame the client cannot parse, which fails its stream the way a broken or overflowed one does. */
    corrupt: () =>
      [...streams].forEach((stream) => {
        streams.delete(stream)
        stream.raw("data: {broken\n\n")
      }),
    connections: () => requests.filter((line) => line === "GET /api/event").length,
  }
}

/** Main storage as the owner sees it: synchronous, JSON-only, and able to fail a chosen write. */
/** What a test seeds: nothing, or an envelope this build may not be able to read. */
type Seed = null | { readonly version: number; readonly runs: string }

const memoryStore = (initial: Seed = null) => {
  let value: Persisted<unknown, unknown>["value"] = initial
  let failing: (write: number) => boolean = () => false
  let writes = 0

  const store = {
    get value() {
      return value
    },
    ready: () => true,
    update: () => {
      throw new Error("the execution owner only replaces its envelope")
    },
    set(next) {
      writes += 1

      if (failing(writes)) throw new Error("main storage write failed")
      // Encoded as desktop main storage does (extension/storage.ts), which refuses values that are not JSON.
      value = Schema.encodeSync(Schema.toCodecJson(Schema.Unknown))(next)
    },
  } satisfies Persisted<unknown, unknown>

  return { store, failWrites: (rule: (write: number) => boolean) => (failing = rule) }
}

const lifetime = () => {
  const controller = new AbortController()
  lifetimes.push(controller)

  return controller.signal
}

const owner = (input: {
  url?: string
  store: Persisted<unknown, unknown>
  mode?: "chat" | "agent"
  signal?: AbortSignal
  headers?: Record<string, string>
  /** Read on every resolution, so a test can change the endpoint or its credential. */
  endpoint?: () => { url: string; headers: Record<string, string> } | undefined
  emit?: { snapshot: (snapshot: ExecutionSnapshot) => void; observation: (observation: Observation) => void }
}) =>
  createExecution({
    store: input.store,
    endpoints: {
      get: (id) => {
        if (id !== "sidecar") return undefined

        if (input.endpoint) {
          const endpoint = input.endpoint()

          return endpoint ? { id, ...endpoint, local: true } : undefined
        }

        return input.url
          ? { id, url: input.url, headers: input.headers ?? { authorization: credential }, local: true }
          : undefined
      },
    },
    mode: () => input.mode ?? "agent",
    signal: AbortSignal.any([...(input.signal ? [input.signal] : []), lifetime()]),
    log: { write: () => undefined },
    emit: input.emit ?? { snapshot: () => undefined, observation: () => undefined },
  })

const configuration = Schema.decodeUnknownSync(RunConfiguration)({
  target: { backend: "opencode", server: "sidecar", environment: "local" },
  workspace: "C:\\work\\game",
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted", variant: "high" },
  permissions: [
    { action: "edit", resource: "*", effect: "ask" },
    { action: "bash", resource: "*", effect: "deny" },
  ],
})

// Exactly what the host does for an Ipc call: decode the input, run the handler, encode the output.
const inspectThroughIpc = async (execution: ReturnType<typeof owner>, input: { server: string }) => {
  const method = Kurisu.spec.methods.inspectServer
  const request = Schema.decodeUnknownSync(method.input)(input)

  return Schema.encodeSync(method.output)(await execution.inspect(request.server, new AbortController().signal))
}

// The only requests the bridge may send: reads (GET, the event stream included) and the one session create. Anything
// else (prompt, interrupt, resume, model/agent switch, move, update, delete) is a failure.
const allowed = /^(GET \/api\/[^ ]+|POST \/api\/session)$/

describe("inspectServer through the Kurisu Ipc", () => {
  test("an unknown server is unavailable and nothing is contacted", async () => {
    const stand = service()
    const reply = await inspectThroughIpc(owner({ url: stand.url, store: memoryStore().store }), { server: "remote-1" })
    expect(reply).toMatchObject({ result: "failed", server: "remote-1", error: "endpoint-unavailable" })
    expect(stand.requests).toEqual([])
  })

  test("a refused credential and a malformed answer have their own categories and leak nothing", async () => {
    const stand = service()

    const refused = await inspectThroughIpc(
      owner({ url: stand.url, store: memoryStore().store, headers: { authorization: "Basic d3Jvbmc6d3Jvbmc=" } }),
      { server: "sidecar" },
    )

    expect(refused).toMatchObject({ result: "failed", error: "authentication-failed" })
    expect(JSON.stringify(refused)).not.toMatch(/Basic|d3Jvbmc|127\.0\.0\.1|Unauthorized/)

    const malformed = service({ info: { version: 7 } })
    expect(
      await inspectThroughIpc(owner({ url: malformed.url, store: memoryStore().store }), { server: "sidecar" }),
    ).toMatchObject({
      result: "failed",
      error: "unsupported-response",
    })

    // A listener that drops every connection: refused at once, unlike a closed port on Windows.
    const dropping = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          socket.end()
        },
        data() {},
      },
    })

    services.push({ stop: () => dropping.stop(true) })
    const unreachable = owner({ url: `http://127.0.0.1:${dropping.port}`, store: memoryStore().store })
    expect(await inspectThroughIpc(unreachable, { server: "sidecar" })).toMatchObject({
      result: "failed",
      error: "unreachable",
    })
  })

  test("a successful inspection reads server.info only", async () => {
    const stand = service()
    const reply = await inspectThroughIpc(owner({ url: stand.url, store: memoryStore().store }), { server: "sidecar" })
    expect(reply).toMatchObject({ result: "available", server: "sidecar", version: "2.0.32", local: true })
    expect(stand.requests).toEqual(["GET /api/info"])
  })
})

describe("preparation", () => {
  test("persists the run and session ID before creating an explicitly configured session", async () => {
    const memory = memoryStore()
    const seen: unknown[] = []

    const stand = service({
      onCreate: async () => {
        seen.push(memory.store.value)

        return undefined
      },
    })

    const result = await owner({ url: stand.url, store: memory.store }).prepare({ configuration })

    expect(result.result).toBe("ready")
    expect(stand.created).toEqual([
      {
        id: result.result === "ready" ? result.session : "",
        location: { directory: "C:\\work\\game" },
        agent: "build",
        model: { providerID: "kurisu-mock", id: "scripted", variant: "high" },
        permissions: configuration.permissions,
      },
    ])
    // At the moment the service saw the create request, the same ID was already stored with a creation intent.
    expect(seen).toMatchObject([
      {
        version: 2,
        runs: [{ session: stand.created[0]?.id, preparation: { state: "creating", attempt: 1 }, reserved: 0 }],
      },
    ])
    expect(stand.requests.every((line) => allowed.test(line))).toBe(true)
  })

  test("a model requested without a variant matches the native default variant", async () => {
    const stand = service()
    const { variant: _variant, ...model } = configuration.model

    const result = await owner({ url: stand.url, store: memoryStore().store }).prepare({
      configuration: { ...configuration, model },
    })

    expect(result.result).toBe("ready")
  })

  test("repeating preparation of a run keeps its native session", async () => {
    const memory = memoryStore()
    const stand = service()
    const execution = owner({ url: stand.url, store: memory.store })
    const first = await execution.prepare({ configuration, task: TaskId.make("ktk_existing") })

    if (first.result !== "ready") throw new Error(`expected ready, got ${first.result}`)
    const again = await execution.retry(first.run)

    expect(again).toEqual(first)
    expect(first.task).toBe(TaskId.make("ktk_existing"))
    expect(stand.created).toHaveLength(1)
  })

  test("a same-ID session with other configuration is reported, never corrected", async () => {
    const stand = service({
      onCreate: async (body) => {
        stand.sessions.set(body.id, { ...body, agent: "plan", projectID: "prj_stub", created: 1 })

        return undefined
      },
    })

    const result = await owner({ url: stand.url, store: memoryStore().store }).prepare({ configuration })

    expect(result).toMatchObject({
      result: "blocked",
      preparation: { state: "blocked", reason: "divergent-configuration", divergent: ["agent"] },
    })
    expect(stand.requests.every((line) => allowed.test(line))).toBe(true)
  })

  test("a lost creation acknowledgement keeps the ID and reconciles read-only before any retry", async () => {
    const memory = memoryStore()
    const stand = service({ onCreate: async () => new Response("bad gateway", { status: 502 }) })
    const execution = owner({ url: stand.url, store: memory.store })
    const lost = await execution.prepare({ configuration })

    if (lost.result !== "uncertain") throw new Error(`expected uncertain, got ${lost.result}`)
    expect(lost.preparation).toMatchObject({ state: "uncertain", reason: "acknowledgement-lost" })

    // The session did commit; the retry finds it with a read and never creates again.
    const retried = await execution.retry(lost.run)
    expect(retried).toMatchObject({ result: "ready", run: lost.run, session: stand.created[0]?.id })
    expect(stand.created).toHaveLength(1)
  })

  test("a retry after a creation that never committed reuses the same session ID", async () => {
    let commit = false

    const stand = service({
      onCreate: async (body) => {
        if (commit) return undefined
        stand.sessions.delete(body.id)

        return new Response("bad gateway", { status: 502 })
      },
    })

    const execution = owner({ url: stand.url, store: memoryStore().store })
    const lost = await execution.prepare({ configuration })

    if (lost.result !== "uncertain") throw new Error(`expected uncertain, got ${lost.result}`)
    commit = true
    expect(await execution.retry(lost.run)).toMatchObject({ result: "ready" })
    expect(stand.created.map((body) => body.id)).toEqual([stand.created[0]?.id, stand.created[0]?.id])
  })

  test("a failed write before creation sends nothing native", async () => {
    const memory = memoryStore()
    memory.failWrites(() => true)
    const stand = service()
    expect(await owner({ url: stand.url, store: memory.store }).prepare({ configuration })).toEqual({
      result: "recording-failed",
    })
    expect(stand.requests.filter((line) => line.startsWith("POST"))).toEqual([])
    expect(memory.store.value).toBeNull()
  })

  test("a failed write after creation keeps the intent, and the next load adopts the same session", async () => {
    const memory = memoryStore()
    memory.failWrites((write) => write === 2)
    const stand = service()
    const result = await owner({ url: stand.url, store: memory.store }).prepare({ configuration })
    expect(result.result).toBe("recording-failed")
    expect(memory.store.value).toMatchObject({ runs: [{ preparation: { state: "creating" } }] })

    memory.failWrites(() => false)
    const restored = await owner({ url: stand.url, store: memory.store }).restore()
    expect(restored).toMatchObject([{ result: "ready", session: stand.created[0]?.id }])
    expect(stand.created).toHaveLength(1)
  })

  test("Chat mode and an unreadable reference store prepare nothing", async () => {
    const stand = service()
    expect(
      await owner({ url: stand.url, store: memoryStore().store, mode: "chat" }).prepare({ configuration }),
    ).toEqual({
      result: "rejected",
      reason: "not-agent-mode",
    })
    const unreadable = { version: 99, runs: "kept for diagnosis" }
    const memory = memoryStore(unreadable)
    expect(await owner({ url: stand.url, store: memory.store }).prepare({ configuration })).toEqual({
      result: "rejected",
      reason: "store-invalid",
    })
    expect(memory.store.value).toEqual(unreadable)
    expect(stand.requests).toEqual([])
  })
})

describe("lifetimes and restore", () => {
  test("a closed caller stops waiting while the owner finishes, and reload sends no work", async () => {
    const arrival = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<undefined>()
    const memory = memoryStore()

    const stand = service({
      onCreate: () => {
        arrival.resolve()

        return gate.promise
      },
    })

    const caller = new AbortController()
    const execution = owner({ url: stand.url, store: memory.store })
    const pending = execution.prepare({ configuration, signal: caller.signal })
    await arrival.promise
    caller.abort()
    expect(await pending).toEqual({ result: "cancelled" })

    gate.resolve(undefined)
    // Operations are serial, so this read-only pass runs after the abandoned preparation has finished.
    expect(await execution.restore()).toMatchObject([{ result: "ready" }])
    expect(execution.runs()).toHaveLength(1)

    const reloaded = owner({ url: stand.url, store: memory.store })
    expect(await reloaded.restore()).toMatchObject([{ result: "ready" }])
    expect(stand.created).toHaveLength(1)
    expect(stand.requests.every((line) => allowed.test(line))).toBe(true)
  })

  test("disposal mid-creation persists no result; the next instance reconciles the intent", async () => {
    const arrival = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<undefined>()
    const memory = memoryStore()

    const stand = service({
      onCreate: () => {
        arrival.resolve()

        return gate.promise
      },
    })

    const instance = new AbortController()
    const pending = owner({ url: stand.url, store: memory.store, signal: instance.signal }).prepare({ configuration })
    await arrival.promise
    instance.abort()
    gate.resolve(undefined)
    expect(await pending).toEqual({ result: "cancelled" })
    expect(memory.store.value).toMatchObject({ runs: [{ preparation: { state: "creating" } }] })

    expect(await owner({ url: stand.url, store: memory.store }).restore()).toMatchObject([{ result: "ready" }])
    expect(stand.created).toHaveLength(1)
  })

  test("a missing, busy or externally changed session is blocked and never repaired or adopted", async () => {
    const stand = service()
    const memory = memoryStore()
    const execution = owner({ url: stand.url, store: memory.store })
    const busy = await execution.prepare({ configuration })
    const missing = await execution.prepare({ configuration })

    if (busy.result !== "ready" || missing.result !== "ready") throw new Error("expected two ready runs")
    stand.active.add(busy.session)
    stand.sessions.delete(missing.session)

    expect(await execution.validate(busy.run)).toMatchObject({
      result: "blocked",
      preparation: { reason: "external-activity" },
    })
    expect(await execution.validate(missing.run)).toMatchObject({
      result: "blocked",
      preparation: { reason: "missing-session" },
    })
    expect(await execution.retry(missing.run)).toEqual({ result: "rejected", reason: "not-retryable" })
    // Work this owner did not start keeps the managed slot.
    expect(await execution.prepare({ configuration })).toEqual({ result: "rejected", reason: "execution-unknown" })

    const changed = service()
    const other = owner({ url: changed.url, store: memoryStore().store })
    const ready = await other.prepare({ configuration })

    if (ready.result !== "ready") throw new Error("expected ready")
    const stored = changed.sessions.get(ready.session)

    if (stored) changed.sessions.set(ready.session, { ...stored, model: { providerID: "other", id: "model" } })
    expect(await other.validate(ready.run)).toMatchObject({
      result: "blocked",
      preparation: { reason: "divergent-configuration", divergent: ["model"] },
    })

    for (const each of [stand, changed]) expect(each.requests.every((line) => allowed.test(line))).toBe(true)
    expect(stand.created).toHaveLength(2)
  })

  test("restore with an unavailable endpoint keeps the saved association untouched", async () => {
    const stand = service()
    const memory = memoryStore()
    const ready = await owner({ url: stand.url, store: memory.store }).prepare({ configuration })

    if (ready.result !== "ready") throw new Error("expected ready")
    const saved = JSON.stringify(memory.store.value)

    expect(await owner({ store: memory.store }).restore()).toEqual([
      { result: "unavailable", failure: "endpoint-unavailable" },
    ])
    expect(JSON.stringify(memory.store.value)).toBe(saved)
    expect(await owner({ url: stand.url, store: memory.store }).validate(ready.run)).toEqual(ready)
  })
})

// Milestone 4: observation ------------------------------------------------------------------------------------------

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`

// Public wire events as the service encodes them. Durable ones carry their per-session sequence.
const durable = <Data extends Record<string, string | number | boolean | object>>(
  type: string,
  session: string,
  data: Data,
  seq: number,
  version = 1,
) => ({
  id: id("evt"),
  created: Date.now(),
  type,
  durable: { aggregateID: session, seq, version },
  data: { sessionID: session, ...data },
})

const ephemeral = <Data extends Record<string, string | number | boolean | object>>(type: string, data: Data) => ({
  id: id("evt"),
  created: Date.now(),
  type,
  data,
})

const wire = {
  started: (session: string, seq: number) => durable("session.execution.started", session, {}, seq),
  succeeded: (session: string, seq: number) => durable("session.execution.succeeded", session, {}, seq),
  delta: (session: string, message: string, delta: string) =>
    ephemeral("session.text.delta", { sessionID: session, assistantMessageID: message, ordinal: 0, delta }),
  ended: (session: string, message: string, text: string, seq: number) =>
    durable("session.text.ended", session, { assistantMessageID: message, ordinal: 0, text }, seq),
  asked: (session: string, request: string) =>
    ephemeral("permission.asked", { id: request, sessionID: session, action: "edit", resources: ["src/game.ts"] }),
  question: (session: string, form: string) =>
    ephemeral("form.created", {
      form: {
        id: form,
        sessionID: session,
        title: "Questions",
        metadata: { kind: "question" },
        fields: [{ key: "q0", type: "string", title: "Which branch?", options: [{ value: "main", label: "main" }] }],
      },
    }),
  child: (child: string, parent: string, seq: number) =>
    durable(
      "session.created",
      child,
      {
        projectID: "prj_stub",
        location: { directory: "C:\\work\\game" },
        parentID: parent,
        slug: "child",
        version: "2.0.32",
      },
      seq,
    ),
}

const message = {
  user: (text: string) => ({ id: id("msg"), type: "user", time: { created: Date.now() }, text }),
  assistant: (...parts: string[]) => ({
    id: id("msg"),
    type: "assistant",
    time: { created: Date.now() },
    agent: "build",
    model: { providerID: "kurisu-mock", id: "scripted" },
    content: parts.map((part) => ({ type: "text", text: part })),
  }),
  idle: (outcome: "succeeded" | "failed" | "interrupted") => ({
    id: id("msg"),
    type: "idle",
    time: { created: Date.now() },
    outcome,
  }),
}

const request = (session: string, requestID: string) => ({
  id: requestID,
  sessionID: session,
  action: "edit",
  resources: ["src/game.ts"],
})

/** Waits for a condition with a real-time deadline, returning as soon as it holds. */
const until = async (condition: () => boolean, ms = 5_000) => {
  const deadline = performance.now() + ms

  while (!condition()) {
    if (performance.now() > deadline) throw new Error("condition not reached in time")
    await Bun.sleep(5)
  }
}

/**
 * Under fake timers the clock does not move by itself and `Bun.sleep` never resolves, so each attempt yields through a
 * real loopback round trip (I/O is not faked) and the wait is bounded by attempts.
 */
const settled = async (condition: () => boolean) => {
  const ticker = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })

  try {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if (condition()) return
      await fetch(`http://127.0.0.1:${ticker.port}/`)
    }
  } finally {
    ticker.stop(true)
  }

  throw new Error("condition not reached")
}

/** An owner whose published snapshots and observations the test can read. */
const observed = (input: Omit<Parameters<typeof owner>[0], "emit">) => {
  const snapshots: ExecutionSnapshot[] = []
  const observations: Observation[] = []

  const execution = owner({
    ...input,
    emit: { snapshot: (value) => snapshots.push(value), observation: (value) => observations.push(value) },
  })

  const latest = (run: string) => snapshots.findLast((snapshot) => snapshot.run === run)

  return { execution, snapshots, observations, latest }
}

/** Prepares a run and waits until it is observed and ready. */
const readyRun = async (watch: ReturnType<typeof observed>) => {
  const result = await watch.execution.prepare({ configuration })

  if (result.result !== "ready") throw new Error(`expected ready, got ${result.result}`)
  await until(() => watch.latest(result.run)?.observation.readiness === "ready")

  return result
}

describe("milestone 3 review corrections", () => {
  test("a confirmed session is not recreated after a transient failure and then a missing answer", async () => {
    const stand = service()
    const memory = memoryStore()
    const watch = observed({ url: stand.url, store: memory.store })
    const run = await readyRun(watch)

    stand.control.failReads = true
    expect(await watch.execution.retry(run.run)).toEqual({ result: "unavailable", failure: "unreachable" })
    expect(watch.execution.runs()?.[0]?.preparation.state).toBe("ready")

    stand.control.failReads = false
    stand.sessions.delete(run.session)
    expect(await watch.execution.retry(run.run)).toMatchObject({
      result: "blocked",
      preparation: { reason: "missing-session" },
    })
    expect(stand.created).toHaveLength(1)
  })

  test("a blocked run refreshes its facts read-only and keeps its block", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    stand.active.add(run.session)
    stand.messages.set(run.session, [message.user("external work"), message.assistant("working")])
    expect(await watch.execution.validate(run.run)).toMatchObject({
      result: "blocked",
      preparation: { reason: "external-activity" },
    })
    await watch.execution.reconcile(run.run)
    expect(watch.execution.getExecution(run.run)).toMatchObject({ snapshot: { execution: { state: "running" } } })

    stand.active.delete(run.session)
    stand.messages.get(run.session)?.push(message.idle("succeeded"))
    expect(await watch.execution.validate(run.run)).toMatchObject({
      result: "blocked",
      preparation: { reason: "external-activity" },
    })

    expect(watch.execution.getExecution(run.run)).toMatchObject({
      snapshot: {
        execution: { state: "ended", end: { kind: "completed" } },
        preparation: { state: "blocked", reason: "external-activity" },
        observation: { origin: "external" },
        report: { state: "none" },
        assessment: { state: "unassessed" },
      },
    })
    expect(stand.requests.every((line) => allowed.test(line))).toBe(true)
    expect(stand.created).toHaveLength(1)
  })
})

describe("live observation", () => {
  test("two runs on one server and reads from several windows share one native stream", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const first = await readyRun(watch)
    const second = await readyRun(watch)

    // Two windows reading the same runs.
    for (let window = 0; window < 2; window += 1) {
      expect(watch.execution.getExecution(first.run).result).toBe("available")
      expect(watch.execution.getExecution(second.run).result).toBe("available")
      expect(watch.execution.listRuns()).toMatchObject({
        result: "available",
        runs: [{ run: first.run }, { run: second.run }],
      })
    }

    expect(stand.connections()).toBe(1)
  })

  test("a permission sent right after connection is kept as pending with its exact identity", async () => {
    const stand = service({
      onConnect: () =>
        [...stand.sessions.keys()].map((session) => {
          stand.permissions.set(session, [request(session, "per_first")])

          return wire.asked(session, "per_first")
        }),
    })

    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    expect(watch.latest(run.run)?.interactions).toMatchObject([
      { kind: "permission", request: "per_first", session: run.session, status: { state: "pending" }, complete: true },
    ])
  })

  test("unrelated sessions are ignored and a verified child's activity is attributed to it", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)
    const child = id("ses")

    stand.push(wire.ended("ses_unrelated0000000000000000", id("msg"), "not ours", 1))
    stand.push(wire.child(child, run.session, 1), wire.ended(child, id("msg"), "child commentary", 2))
    await until(() => watch.observations.some((item) => item.kind === "commentary"))

    const commentary = watch.observations.filter((item) => item.kind === "commentary")
    expect(commentary).toHaveLength(1)
    expect(commentary[0]).toMatchObject({
      attribution: { session: child, role: "child", parent: run.session },
      delivery: "live",
      origin: "external",
      content: { text: "child commentary" },
    })
    expect(await watch.execution.getActivity(run.run, SessionID.make(id("ses")))).toEqual({
      result: "failed",
      error: "session-not-tracked",
    })
  })

  test("identical text stays two messages, a repeated event is ignored and an ending replaces fragments", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)
    const [a, b, c] = [id("msg"), id("msg"), id("msg")]
    const first = wire.ended(run.session, a, "Same text", 1)

    stand.push(first, wire.ended(run.session, b, "Same text", 2), first)
    stand.push(wire.delta(run.session, c, "draft that will be revised"), wire.ended(run.session, c, "final text", 3))
    await until(() => watch.observations.filter((item) => item.kind === "commentary").length >= 3)
    await Bun.sleep(300)

    const commentary = watch.observations.flatMap((item) => (item.kind === "commentary" ? [item] : []))
    expect(commentary.map((item) => [item.message, item.content.text, item.phase])).toEqual([
      [a, "Same text", "final"],
      [b, "Same text", "final"],
      [c, "final text", "final"],
    ])
  })

  test("a snapshot that arrives after newer live events does not overwrite them", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)
    const gate = Promise.withResolvers<void>()
    stand.control.hold = gate.promise

    const reconciling = watch.execution.reconcile(run.run)
    await until(() => stand.requests.filter((line) => line.endsWith("/message")).length >= 2)

    // The service moves on while the snapshot read is held.
    stand.active.add(run.session)
    stand.permissions.set(run.session, [request(run.session, "per_live")])
    stand.push(wire.started(run.session, 1), wire.asked(run.session, "per_live"))
    await until(() => watch.latest(run.run)?.interactions.some((item) => item.kind === "permission") === true)
    const mark = watch.snapshots.length

    stand.control.hold = Promise.resolve()
    gate.resolve()
    await reconciling
    await until(() => watch.latest(run.run)?.observation.reconciliation.state === "current")

    for (const snapshot of watch.snapshots.slice(mark).filter((item) => item.run === run.run)) {
      expect(snapshot.execution.state).toBe("running")
      expect(snapshot.interactions).toMatchObject([{ request: "per_live", status: { state: "pending" } }])
    }
  })

  test("an ended or broken stream invalidates readiness, records a gap, reconnects and reconciles", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    for (const end of [stand.end, stand.corrupt]) {
      const connections = stand.connections()
      end()
      await until(() => watch.latest(run.run)?.observation.readiness === "not-ready")
      expect(watch.latest(run.run)).toMatchObject({
        execution: { state: "unknown", reason: "disconnected" },
        connection: { state: "reconnecting" },
      })
      expect(watch.latest(run.run)?.gaps.at(-1)).toMatchObject({ source: "event-stream" })
      expect(watch.latest(run.run)?.gaps.at(-1)?.until).toBeUndefined()

      await until(
        () => stand.connections() > connections && watch.latest(run.run)?.observation.readiness === "ready",
        4_000,
      )
      expect(watch.latest(run.run)?.gaps.at(-1)?.until).toBeNumber()
      expect(watch.observations.at(-1)).toMatchObject({ kind: "recovery", change: "gap", delivery: "live" })
    }
  })

  test("old outcomes never end newer work", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    stand.messages.set(run.session, [
      message.user("first"),
      message.assistant("done"),
      message.idle("succeeded"),
      message.user("second"),
    ])
    await watch.execution.reconcile(run.run)
    expect(watch.execution.getExecution(run.run)).toMatchObject({
      snapshot: { execution: { state: "unknown", reason: "not-inspectable" } },
    })

    stand.active.add(run.session)
    await watch.execution.reconcile(run.run)
    expect(watch.execution.getExecution(run.run)).toMatchObject({ snapshot: { execution: { state: "running" } } })
  })

  test("a permission or form that vanishes during a disconnect becomes gone with an unknown disposition", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    stand.permissions.set(run.session, [request(run.session, "per_vanish")])
    stand.push(wire.asked(run.session, "per_vanish"), wire.question(run.session, "frm_vanish"))
    await until(() => watch.latest(run.run)?.interactions.length === 2)

    stand.permissions.delete(run.session)
    stand.end()
    await until(() => watch.latest(run.run)?.observation.readiness === "not-ready")
    await until(() => watch.latest(run.run)?.observation.readiness === "ready", 4_000)

    expect(watch.latest(run.run)?.interactions).toMatchObject([
      { kind: "permission", request: "per_vanish", status: { state: "gone", disposition: "unknown" } },
      {
        kind: "question",
        form: "frm_vanish",
        questions: [{ question: "Which branch?", options: [{ value: "main" }] }],
        status: { state: "gone", disposition: "unknown" },
      },
    ])
  })

  test("a failing or stalled character consumer holds up neither ingestion nor A's state", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    watch.execution.observe(() => {
      throw new Error("character runtime failed")
    })
    watch.execution.observe(() => new Promise(() => undefined))
    stand.push(wire.started(run.session, 1), wire.ended(run.session, id("msg"), "still reported", 2))

    await until(() => watch.observations.some((item) => item.kind === "commentary"))
    expect(watch.latest(run.run)?.execution.state).toBe("running")
  })

  test("a reload restores facts without execution requests or historical narration, and revisions keep rising", async () => {
    const stand = service()
    const memory = memoryStore()
    const lifetime = new AbortController()
    const first = observed({ url: stand.url, store: memory.store, signal: lifetime.signal })
    const run = await readyRun(first)

    stand.messages.set(run.session, [message.user("external"), message.assistant("history that must not be narrated")])
    stand.push(wire.ended(run.session, id("msg"), "live once", 1))
    await until(() => first.observations.some((item) => item.kind === "commentary"))

    const before = Math.max(
      ...first.snapshots.map((item) => item.revision),
      ...first.observations.map((item) => item.revision),
    )

    lifetime.abort()

    const second = observed({ url: stand.url, store: memory.store })
    await second.execution.restore()
    await until(() => second.latest(run.run)?.observation.readiness === "ready")

    expect(Math.min(...second.snapshots.map((item) => item.revision))).toBeGreaterThan(before)
    expect(second.observations.every((item) => item.kind === "recovery")).toBe(true)

    const page = await second.execution.getActivity(run.run)
    expect(page).toMatchObject({
      result: "available",
      page: {
        items: [{ kind: "commentary", delivery: "recovered", content: { text: "history that must not be narrated" } }],
      },
    })
    expect(second.observations.every((item) => item.kind === "recovery")).toBe(true)
    expect(stand.created).toHaveLength(1)
    expect(stand.requests.every((line) => allowed.test(line))).toBe(true)
  })

  test("large output and many interactions stay within bounds and say they are incomplete", async () => {
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const run = await readyRun(watch)

    stand.push(...Array.from({ length: 300 }, (_, index) => wire.asked(run.session, `per_${index}`)))
    stand.push(wire.ended(run.session, id("msg"), "x".repeat(100_000), 1))
    await until(
      () =>
        watch.latest(run.run)?.interactionTotal === 300 &&
        watch.observations.some((item) => item.kind === "commentary"),
    )

    const snapshot = watch.latest(run.run)
    expect(snapshot?.interactions.length).toBeLessThanOrEqual(ExecutionLimits.list)
    expect(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength).toBeLessThanOrEqual(
      ExecutionLimits.payloadBytes,
    )
    expect(watch.observations.find((item) => item.kind === "commentary")).toMatchObject({
      content: { complete: false, total: 100_000 },
    })

    stand.messages.set(run.session, [message.assistant(...Array.from({ length: 80 }, (_, index) => `part ${index}`))])
    expect(await watch.execution.getActivity(run.run)).toMatchObject({
      result: "available",
      page: { omitted: 16, complete: false },
    })
  })

  test("a failed reference write stops readiness and keeps the recoverable references", async () => {
    const stand = service()
    const memory = memoryStore()
    const watch = observed({ url: stand.url, store: memory.store })
    const run = await readyRun(watch)
    const saved = JSON.stringify(memory.store.value)

    memory.failWrites(() => true)
    stand.push(wire.started(run.session, 1))
    await until(() => watch.latest(run.run)?.observation.failure === "recording-failed")

    expect(watch.latest(run.run)?.observation.readiness).toBe("not-ready")
    expect(await watch.execution.whenReady(run.run, { signal: new AbortController().signal, timeout: 50 })).toBe(false)
    expect(JSON.stringify(memory.store.value)).toBe(saved)
  })
})

describe("stream deadlines", () => {
  afterEach(() => jest.useRealTimers())

  test("a stalled stream is replaced after 45 seconds without activity", async () => {
    jest.useFakeTimers()
    const stand = service()
    const watch = observed({ url: stand.url, store: memoryStore().store })
    const result = await watch.execution.prepare({ configuration })

    if (result.result !== "ready") throw new Error("expected ready")
    await settled(() => watch.latest(result.run)?.observation.readiness === "ready")

    // No heartbeat arrives; 45 seconds pass.
    jest.setSystemTime(Date.now() + 50_000)
    jest.advanceTimersByTime(50_000)
    await settled(() => watch.latest(result.run)?.observation.readiness === "not-ready")
    expect(watch.latest(result.run)?.gaps.at(-1)?.description).toContain("stalled")

    jest.advanceTimersByTime(1_000)
    await settled(() => stand.connections() === 2 && watch.latest(result.run)?.observation.readiness === "ready")
  })

  test("a changed credential replaces the stream with a fresh client", async () => {
    jest.useFakeTimers()
    const rotated = "Basic b3BlbmNvZGU6cm90YXRlZA=="
    const stand = service()
    let authorization = credential

    const watch = observed({
      store: memoryStore().store,
      endpoint: () => ({ url: stand.url, headers: { authorization } }),
    })

    const result = await watch.execution.prepare({ configuration })

    if (result.result !== "ready") throw new Error("expected ready")
    await settled(() => watch.latest(result.run)?.observation.readiness === "ready")

    stand.control.credential = rotated
    authorization = rotated
    jest.advanceTimersByTime(15_000)
    await settled(
      () =>
        [...stand.streams].some((stream) => stream.credential === rotated) &&
        watch.latest(result.run)?.observation.readiness === "ready",
    )

    expect(stand.connections()).toBe(2)
    expect(watch.latest(result.run)?.observation.reconciliation.state).toBe("current")
  })
})

test("a version 1 reference envelope is migrated explicitly and its run keeps its identity", async () => {
  const stand = service()
  const memory = memoryStore()
  const first = await owner({ url: stand.url, store: memory.store }).prepare({ configuration })

  if (first.result !== "ready") throw new Error("expected ready")

  // Rewrite what Milestone 3 stored: version 1 records had no revision reservation or last observation.
  const current = Schema.decodeUnknownSync(
    Schema.Struct({ runs: Schema.Array(Schema.Record(Schema.String, Schema.Json)) }),
  )(memory.store.value)

  memory.store.set({
    version: 1,
    runs: current.runs.map((record) =>
      Object.fromEntries(Object.entries(record).filter(([field]) => !["reserved", "gaps", "observed"].includes(field))),
    ),
  })

  const migrated = observed({ url: stand.url, store: memory.store })
  await migrated.execution.restore()
  expect(memory.store.value).toMatchObject({
    version: 2,
    runs: [{ run: first.run, session: first.session, reserved: 0, gaps: [] }],
  })
  await until(() => migrated.latest(first.run)?.observation.readiness === "ready")
  expect(stand.created).toHaveLength(1)
})

// Found by the isolated smoke test: a respawned service refused the first reads, each failed reconnection attempt
// added another gap, and a tool lost its name across the disconnect.
test("one outage records one gap, a failed reconciliation is retried, and tools keep their names", async () => {
  const stand = service()
  const watch = observed({ url: stand.url, store: memoryStore().store })
  const run = await readyRun(watch)
  const call = "call_write"
  const assistant = id("msg")

  stand.push(
    durable("session.tool.input.started", run.session, { assistantMessageID: assistant, id: call, name: "write" }, 1),
    durable(
      "session.tool.called",
      run.session,
      { assistantMessageID: assistant, id: call, input: {}, executed: true },
      2,
    ),
  )
  await until(() => watch.observations.some((item) => item.kind === "tool"))

  stand.control.failEvents = true
  stand.end()
  // The first reconnection attempt (after 1 s) is refused; the second (2 s later) connects but its reads fail once.
  await until(() => stand.requests.filter((line) => line === "GET /api/event").length >= 2, 4_000)
  stand.control.failEvents = false
  stand.control.failReads = true
  await until(() => watch.latest(run.run)?.observation.reconciliation.state === "failed", 6_000)
  stand.control.failReads = false
  await until(() => watch.latest(run.run)?.observation.readiness === "ready", 4_000)

  expect(watch.latest(run.run)?.gaps.filter((item) => item.source === "event-stream")).toMatchObject([
    { description: "Stream ended; live events were not received" },
  ])
  expect(watch.latest(run.run)?.gaps.at(-1)?.until).toBeNumber()

  stand.push(
    durable(
      "session.tool.failed",
      run.session,
      {
        assistantMessageID: assistant,
        id: call,
        error: { type: "aborted", message: "Tool execution interrupted: write" },
        executed: true,
      },
      3,
      2,
    ),
  )
  await until(() => watch.observations.some((item) => item.kind === "tool" && item.phase === "failed"))
  expect(watch.observations.findLast((item) => item.kind === "tool")).toMatchObject({ name: "write", phase: "failed" })
}, // Real reconnection backoff (1 s, then 2 s) and one reconciliation retry (1 s) are the behaviour under test.
20_000)
