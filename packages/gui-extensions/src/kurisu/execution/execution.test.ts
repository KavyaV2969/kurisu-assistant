import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionNotFoundError, UnauthorizedError } from "@opencode/protocol/errors"
import type { Persisted } from "../../sdk/core"
import { Kurisu, RunConfiguration, TaskId } from "../contract"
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

afterEach(() => services.splice(0).forEach((service) => service.stop()))

const service = (options: { info?: object; onCreate?: (body: CreateBody) => Promise<Response | undefined> } = {}) => {
  const sessions = new Map<string, Stored>()
  const active = new Set<string>()
  const inbox = new Map<string, string[]>()
  const requests: string[] = []
  const created: CreateBody[] = []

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

  const info = (stored: Stored) => ({
    id: stored.id,
    projectID: stored.projectID,
    agent: stored.agent,
    model: stored.model,
    permissions: stored.permissions,
    location: stored.location,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: stored.created, updated: stored.created },
  })

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      requests.push(`${request.method} ${url.pathname}`)

      if (request.headers.get("authorization") !== credential) return unauthorized()

      if (url.pathname === "/api/info")
        return Response.json(options.info ?? { version: "2.0.32", pid: 42, urls: [url.origin], paths: { tmp: "/tmp" } })

      if (url.pathname === "/api/session/active")
        return Response.json({ data: Object.fromEntries([...active].map((id) => [id, { type: "running" }])) })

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

      const match = url.pathname.match(/^\/api\/session\/([^/]+)(\/inbox)?$/)
      const stored = match ? sessions.get(match[1]) : undefined

      if (match && !stored) return notFound(match[1])

      if (match && stored && match[2])
        return Response.json({ data: (inbox.get(stored.id) ?? []).map((id) => ({ id })) })

      if (match && stored && request.method === "GET") return Response.json({ data: info(stored) })

      return new Response("not part of the stand-in", { status: 500 })
    },
  })

  services.push({ stop: () => server.stop(true) })

  return { url: `http://127.0.0.1:${server.port}`, sessions, active, inbox, requests, created }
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
      value = JSON.parse(JSON.stringify(next))
    },
  } satisfies Persisted<unknown, unknown>

  return { store, failWrites: (rule: (write: number) => boolean) => (failing = rule) }
}

const owner = (input: {
  url?: string
  store: Persisted<unknown, unknown>
  mode?: "chat" | "agent"
  signal?: AbortSignal
  headers?: Record<string, string>
}) =>
  createExecution({
    store: input.store,
    endpoints: {
      get: (id) =>
        id === "sidecar" && input.url
          ? { id, url: input.url, headers: input.headers ?? { authorization: credential }, local: true }
          : undefined,
    },
    mode: () => input.mode ?? "agent",
    signal: input.signal ?? new AbortController().signal,
    log: { write: () => undefined },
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

// Requests a preparation may send. Anything else (prompt, interrupt, model/agent switch, move, update) is a failure.
const allowed =
  /^(GET \/api\/info|POST \/api\/session|GET \/api\/session\/active|GET \/api\/session\/ses_[^/]+(\/inbox)?)$/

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
      { version: 1, runs: [{ session: stand.created[0]?.id, preparation: { state: "creating", attempt: 1 } }] },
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
