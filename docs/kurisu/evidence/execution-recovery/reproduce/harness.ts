// Milestone 1 recovery harness (docs/kurisu/execution-trace.md). Public promise client only; never prints or stores the
// service password. Run from this directory: bun harness.ts <phase1|phase2|observe <label>|pid>, KURISU_DEV_ROOT set.
import { readdirSync, existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { OpenCode } from "../../../../../packages/client/src/promise/index.ts"

const PROFILE = process.env.KURISU_DEV_ROOT ?? (() => { throw new Error("set KURISU_DEV_ROOT to the disposable profile") })()
const WORKSPACE = join(PROFILE, "workspace")
const OUT = process.env.KURISU_EVIDENCE_OUT ?? join(PROFILE, "m1-out")
mkdirSync(OUT, { recursive: true })
const STATE = join(OUT, "state.json")

const findRegistration = (dir: string): string | undefined => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findRegistration(path)
      if (found) return found
    } else if (/^service(-local)?\.json$/.test(entry.name) && path.includes("desktop-test-root")) return path
  }
}

const registration = () => {
  const file = findRegistration(PROFILE)
  if (!file) throw new Error("no isolated service registration found")
  return { file, info: JSON.parse(readFileSync(file, "utf8")) as { url: string; pid: number; password?: string; version?: string } }
}

const connect = () => {
  const { info } = registration()
  const url = info.url.replace("0.0.0.0", "127.0.0.1")
  if (!/^https?:\/\/127\.0\.0\.1:3084/.test(url)) throw new Error(`refusing non-isolated endpoint ${url}`)
  const headers = info.password ? { authorization: `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}` } : {}
  return OpenCode.make({ baseUrl: url, headers } as never)
}

const now = () => new Date().toISOString()
const t0 = Date.now()
const rel = () => Date.now() - t0
// Receipt time per event, so `ms` is when the stream delivered it rather than when it was summarised.
const received = new WeakMap<object, number>()

// Compact, sanitised event view: identities, types and the fields that matter for correlation.
const compact = (event: any) => {
  const d = event.data ?? {}
  const keep: Record<string, unknown> = { ms: received.get(event) ?? rel(), id: event.id, type: event.type }
  if (event.durable) keep.seq = event.durable.seq
  for (const key of ["sessionID", "inboxID", "assistantMessageID", "requestID", "reply", "reason", "agent", "previous", "action", "resources", "delivery", "ordinal"])
    if (d[key] !== undefined) keep[key] = d[key]
  if (event.type === "permission.asked") keep.requestID = d.id
  if (d.id && event.type.startsWith("session.tool")) keep.toolCallID = d.id
  if (d.name) keep.name = d.name
  if (d.error) keep.error = d.error
  if (d.item) keep.item = { type: d.item.type, delivery: d.item.delivery, text: d.item.payload?.text?.slice(0, 80) }
  if (event.type === "session.synthetic") keep.synthetic = { text: d.text?.slice(0, 100), description: d.description, metadata: d.metadata }
  if (event.type === "session.created") keep.created = { permissions: d.permissions, model: d.model, agent: d.agent, location: d.location?.directory }
  if (event.type === "session.model.selected") keep.model = d.model
  if (event.type === "session.tool.called") keep.input = d.input
  if (event.type === "session.step.ended") keep.finish = d.finish
  if (event.type === "form.created") keep.form = { id: d.form?.id, sessionID: d.form?.sessionID }
  if (event.type === "form.replied" || event.type === "form.cancelled") keep.formID = d.id
  if (event.type === "log.synced") Object.assign(keep, { aggregateID: event.aggregateID, seq: event.seq })
  return keep
}

const recorder = (client: ReturnType<typeof connect>) => {
  const events: any[] = []
  const waiters: { match: (e: any) => boolean; resolve: (e: any) => void }[] = []
  const abort = new AbortController()
  let connected!: () => void
  const ready = new Promise<void>((r) => (connected = r))
  let error: unknown
  ;(async () => {
    try {
      for await (const event of client.event.subscribe({ signal: abort.signal })) {
        if (event.type === "server.connected") connected()
        received.set(event, rel())
        events.push(event)
        for (const w of [...waiters]) if (w.match(event)) {
          waiters.splice(waiters.indexOf(w), 1)
          w.resolve(event)
        }
      }
    } catch (e) {
      error = e
    }
  })()
  return {
    ready,
    events,
    error: () => error,
    stop: () => abort.abort(),
    // Searches already-received events first so a fast event is never missed.
    waitFor: (match: (e: any) => boolean, ms = 30_000) => {
      const seen = events.find(match)
      if (seen) return Promise.resolve(seen)
      return new Promise<any>((resolve, reject) => {
        const w = { match, resolve }
        waiters.push(w)
        setTimeout(() => {
          const i = waiters.indexOf(w)
          if (i >= 0) {
            waiters.splice(i, 1)
            reject(new Error(`timeout waiting for event after ${ms}ms`))
          }
        }, ms)
      })
    },
    forSession: (sessionID: string) =>
      events
        .filter((e) => e.type === "server.connected" || e.data?.sessionID === sessionID || e.data?.form?.sessionID === sessionID)
        .filter((e) => !["session.text.delta", "session.reasoning.delta", "session.tool.input.delta"].includes(e.type))
        .map(compact),
    deltaCount: (sessionID: string) =>
      events.filter((e) => e.data?.sessionID === sessionID && e.type.endsWith(".delta")).length,
  }
}

const terminal = (sessionID: string) => (e: any) =>
  e.data?.sessionID === sessionID &&
  ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"].includes(e.type)

const readLog = async (client: ReturnType<typeof connect>, sessionID: string, after?: number) => {
  const items: any[] = []
  for await (const item of client.session.log({ sessionID, after })) items.push(compact(item))
  return items
}

const snapshot = async (client: ReturnType<typeof connect>, sessionID: string, file?: string) => {
  const info: any = await client.session.get({ sessionID })
  const messages: any = await client.message.list({ sessionID, limit: 200, order: "asc" } as never)
  const permissions: any = await client.permission.list({ sessionID })
  const forms: any = await client.session.form.list({ sessionID })
  const inbox: any = await client.session.inbox.list({ sessionID })
  const active: any = await client.session.active()
  const list = (value: any) => (Array.isArray(value) ? value : (value?.data ?? value?.items ?? []))
  return {
    at: now(),
    session: { id: info.id, outcome: info.outcome, time: info.time, permissions: info.permissions, model: info.model, agent: info.agent },
    active: Object.keys(active ?? {}).includes(sessionID),
    activeAll: active,
    messages: list(messages).map((m: any) => ({
      id: m.id,
      type: m.type,
      text: (m.text ?? m.payload?.text)?.slice?.(0, 100),
      metadata: m.metadata,
      description: m.description,
      outcome: m.outcome,
      error: m.error,
      finish: m.finish,
      tools: m.content?.filter?.((c: any) => c.type === "tool").map((c: any) => ({ id: c.id, name: c.name, status: c.state?.status, error: c.state?.error })),
      textParts: m.content?.filter?.((c: any) => c.type === "text").map((c: any) => c.text?.slice(0, 80)),
    })),
    pendingPermissions: list(permissions).map((p: any) => ({ id: p.id, action: p.action, resources: p.resources })),
    pendingForms: list(forms).map((f: any) => ({ id: f.id })),
    inbox: list(inbox).map((i: any) => ({ id: i.id, type: i.type, delivery: i.delivery })),
    file: file ? { path: file.replace(PROFILE, "<profile>"), exists: existsSync(file) } : undefined,
  }
}

const save = (name: string, value: unknown) =>
  writeFileSync(join(OUT, name), JSON.stringify(value, (_k, v) => (typeof v === "string" ? v.replaceAll(PROFILE, "<profile>").replaceAll(PROFILE.replaceAll("\\", "/"), "<profile>") : v), 2))

const loadState = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {})
const saveState = (patch: object) => writeFileSync(STATE, JSON.stringify({ ...loadState(), ...patch }, undefined, 2))

const ASK = [{ action: "edit", resource: "*", effect: "ask" as const }]

const createSession = async (client: ReturnType<typeof connect>, title: string, permissions?: typeof ASK) =>
  ((await client.session.create({ title, location: { directory: WORKSPACE }, ...(permissions ? { permissions } : {}) } as never)) as any).id as string

// Starts a write that needs permission; resolves with the pending request.
const writeUntilAsked = async (client: ReturnType<typeof connect>, rec: ReturnType<typeof recorder>, sessionID: string, file: string) => {
  const promptID = `msg_m1_${Math.random().toString(36).slice(2, 10)}`
  const admitted: any = await client.session.prompt({ sessionID, id: promptID, text: `MOCK:WRITE ${file}` } as never)
  const asked = await rec.waitFor((e) => e.type === "permission.asked" && e.data.sessionID === sessionID)
  const viaGet: any = await client.permission.get({ sessionID, requestID: asked.data.id })
  return { promptID, admitted: { id: admitted.id, type: admitted.type, delivery: admitted.delivery, sessionID: admitted.sessionID }, requestID: asked.data.id as string, viaGet: { id: viaGet.id, action: viaGet.action, source: viaGet.source } }
}

const settle = async (rec: ReturnType<typeof recorder>, sessionID: string, ms = 30_000) => {
  const ended = await rec.waitFor(terminal(sessionID), ms)
  // Allow trailing projections/events to land.
  await Bun.sleep(1500)
  return compact(ended)
}

const phase1 = async () => {
  const client = connect()
  const rec = recorder(client)
  await rec.ready
  const result: Record<string, any> = { startedAt: now(), service: { version: registration().info.version } }

  // S1: permission denied.
  {
    const file = join(WORKSPACE, "s1-denied.txt")
    const sessionID = await createSession(client, "M1 S1 denied", ASK)
    const asked = await writeUntilAsked(client, rec, sessionID, file)
    const before = await snapshot(client, sessionID, file)
    const replyAck = await client.permission.reply({ sessionID, requestID: asked.requestID, decision: "reject" } as never)
    const ended = await settle(rec, sessionID)
    const after = await snapshot(client, sessionID, file)
    const log = await readLog(client, sessionID)
    result.s1 = { sessionID, file, ...asked, pendingBeforeReply: before.pendingPermissions, replyAck: replyAck ?? null, ended, after, logTail: log.slice(-12) }
    save("s1-prerestart-events.json", rec.forSession(sessionID))
    save("s1-prerestart-log.json", log)
  }

  // S2: explicit interrupt while permission is pending, no automatic resumption.
  {
    const file = join(WORKSPACE, "s2-interrupt.txt")
    const sessionID = await createSession(client, "M1 S2 interrupt", ASK)
    const asked = await writeUntilAsked(client, rec, sessionID, file)
    const sentAt = rel()
    const ack: any = await client.session.interrupt({ sessionID, resume: false })
    const ackAt = rel()
    const ended = await settle(rec, sessionID)
    const after = await snapshot(client, sessionID, file)
    const log = await readLog(client, sessionID)
    const replied = rec.events.find((e) => e.type === "permission.replied" && e.data.requestID === asked.requestID)
    result.s2 = { sessionID, file, ...asked, interrupt: { ack, sentAtMs: sentAt, ackAtMs: ackAt }, ended, permissionRepliedEvent: replied ? compact(replied) : null, after, logTail: log.slice(-12) }
    save("s2-prerestart-events.json", rec.forSession(sessionID))
    save("s2-prerestart-log.json", log)
  }

  // S4: completed write.
  {
    const file = join(WORKSPACE, "s4-completed.txt")
    const sessionID = await createSession(client, "M1 S4 completed", ASK)
    const asked = await writeUntilAsked(client, rec, sessionID, file)
    await client.permission.reply({ sessionID, requestID: asked.requestID, decision: "once" } as never)
    const ended = await settle(rec, sessionID)
    const after = await snapshot(client, sessionID, file)
    const log = await readLog(client, sessionID)
    result.s4 = { sessionID, file, ...asked, ended, after, fileMtime: existsSync(file) ? statSync(file).mtimeMs : null, logTail: log.slice(-8) }
    save("s4-prerestart-events.json", rec.forSession(sessionID))
    save("s4-prerestart-log.json", log)
  }

  // S5: idle interrupt on a known idle session, plus an unknown session for comparison.
  {
    const sessionID = await createSession(client, "M1 S5 idle")
    await client.session.prompt({ sessionID, text: "hello idle" } as never)
    await settle(rec, sessionID)
    const before = await snapshot(client, sessionID)
    const mark = rec.events.length
    const ack: any = await client.session.interrupt({ sessionID })
    await Bun.sleep(2000)
    const eventsAfter = rec.events.slice(mark).filter((e) => e.data?.sessionID === sessionID).map(compact)
    const after = await snapshot(client, sessionID)
    let unknown: unknown
    try {
      unknown = { ok: await client.session.interrupt({ sessionID: "ses_m1_does_not_exist" }) }
    } catch (e: any) {
      unknown = { error: e?._tag ?? e?.name, status: e?.status, message: String(e?.message ?? e).slice(0, 160) }
    }
    result.s5 = { sessionID, ack, eventsAfterInterrupt: eventsAfter, before: { outcome: before.session.outcome, idle: before.session.time?.idle }, after: { outcome: after.session.outcome, idle: after.session.time?.idle, active: after.active }, unknownSession: unknown }
    save("s5-events.json", rec.forSession(sessionID))
  }

  // Identity: prompt ID reuse.
  {
    const a = await createSession(client, "M1 ID a")
    const b = await createSession(client, "M1 ID b")
    const id = `msg_m1_idem_${Date.now()}`
    const attempt = async (label: string, run: () => Promise<any>) => {
      try {
        const value = await run()
        return { label, ok: { id: value.id, type: value.type, sessionID: value.sessionID, delivery: value.delivery, text: value.payload?.text } }
      } catch (e: any) {
        return { label, error: { tag: e?._tag ?? e?.name, status: e?.status, message: String(e?.message ?? e).slice(0, 200) } }
      }
    }
    const steps = []
    const mark = rec.events.length
    steps.push(await attempt("admit pending (resume:false)", () => client.session.prompt({ sessionID: a, id, text: "first payload", resume: false } as never)))
    steps.push(await attempt("retry pending, changed text (resume:false)", () => client.session.prompt({ sessionID: a, id, text: "CHANGED payload", resume: false } as never)))
    steps.push({ label: "inbox after pending retry", inbox: ((await client.session.inbox.list({ sessionID: a })) as any[]).map((i) => ({ id: i.id, text: i.payload?.text })) })
    steps.push(await attempt("same id, other session", () => client.session.prompt({ sessionID: b, id, text: "first payload", resume: false } as never)))
    steps.push(await attempt("same id, synthetic type", () => client.session.synthetic({ sessionID: a, id, text: "synthetic", resume: false } as never)))
    steps.push(await attempt("retry pending, resume default (wakes)", () => client.session.prompt({ sessionID: a, id, text: "first payload" } as never)))
    await settle(rec, a)
    const deliveredMark = rec.events.length
    steps.push(await attempt("retry after delivery, changed text", () => client.session.prompt({ sessionID: a, id, text: "CHANGED after delivery" } as never)))
    await Bun.sleep(3000)
    const afterRetry = rec.events.slice(deliveredMark).filter((e) => e.data?.sessionID === a).map(compact)
    const messages = ((await client.message.list({ sessionID: a, limit: 200, order: "asc" } as never)) as any)
    const list = Array.isArray(messages) ? messages : (messages?.data ?? [])
    result.identity = {
      sessionA: a,
      sessionB: b,
      promptID: id,
      steps,
      eventsAfterDeliveredRetry: afterRetry,
      userMessages: list.filter((m: any) => m.type === "user").map((m: any) => ({ id: m.id, text: m.text ?? m.payload?.text })),
      events: rec.events.slice(mark).filter((e) => e.data?.sessionID === a || e.data?.sessionID === b).filter((e) => !e.type.endsWith(".delta")).map(compact),
    }
  }

  result.unrelatedEventTypes = [...new Set(rec.events.map((e) => e.type))].sort()
  result.statusEventsSeen = rec.events.filter((e) => e.type === "session.status" || e.type === "session.idle").length
  rec.stop()
  save("phase1.json", result)
  saveState({ s1: result.s1.sessionID, s2: result.s2.sessionID, s4: result.s4.sessionID, s5: result.s5.sessionID, idA: result.identity.sessionA, files: { s1: result.s1.file, s2: result.s2.file, s4: result.s4.file, s4mtime: result.s4.fileMtime }, watermarks: Object.fromEntries(["s1", "s2", "s4", "s5"].map((k) => [k, result[k]?.logTail?.findLast?.((i: any) => i.type === "log.synced")?.seq])) })
  console.log(JSON.stringify({ s1: result.s1.ended, s2: { ack: result.s2.interrupt, ended: result.s2.ended }, s4: result.s4.ended, s5: result.s5.ack, identity: result.identity.steps.map((s: any) => s.label + ": " + (s.ok ? "ok " + s.ok.text : s.error ? "error " + s.error.status + " " + s.error.tag : "")) }, undefined, 2))
}

const phase2 = async () => {
  const client = connect()
  const rec = recorder(client)
  await rec.ready
  // S1b: repeat the denial so its boot-time resumption is captured by the reconnecting watcher.
  {
    const file = join(WORKSPACE, "s1b-denied.txt")
    const sessionID = await createSession(client, "M1 S1b denied repeat", ASK)
    const asked = await writeUntilAsked(client, rec, sessionID, file)
    await client.permission.reply({ sessionID, requestID: asked.requestID, decision: "reject" } as never)
    const ended = await settle(rec, sessionID)
    const after = await snapshot(client, sessionID, file)
    save("s1b-prerestart.json", { sessionID, file, ...asked, ended, after, events: rec.forSession(sessionID) })
    saveState({ s1b: sessionID, files: { ...loadState().files, s1b: file } })
    console.log(JSON.stringify({ s1b: sessionID, ended }))
  }
  const file = join(WORKSPACE, "s3-death.txt")
  const sessionID = await createSession(client, "M1 S3 process death", ASK)
  const asked = await writeUntilAsked(client, rec, sessionID, file)
  const before = await snapshot(client, sessionID, file)
  const log = await readLog(client, sessionID)
  save("s3-prekill-events.json", rec.forSession(sessionID))
  save("s3-prekill-log.json", log)
  save("s3-prekill.json", { sessionID, file, ...asked, before })
  saveState({ s3: sessionID, files: { ...loadState().files, s3: file }, watermarks: { ...loadState().watermarks, s3: log.findLast((i: any) => i.type === "log.synced")?.seq } })
  rec.stop()
  console.log(JSON.stringify({ sessionID, requestID: asked.requestID, active: before.active, pending: before.pendingPermissions }))
}

// Observe recovery without prompting or resuming: live events for a window, then durable logs after the
// pre-restart watermark and fresh snapshots.
const observe = async (label: string) => {
  const client = connect()
  const rec = recorder(client)
  await rec.ready
  await Bun.sleep(Number(process.env.OBSERVE_MS ?? 15000))
  const state = loadState()
  const out: Record<string, any> = { label, at: now(), service: { version: registration().info.version } }
  for (const key of ["s1", "s1b", "s2", "s3", "s4", "s5"]) {
    const sessionID = state[key]
    if (!sessionID) continue
    const file = state.files?.[key]
    out[key] = {
      sessionID,
      liveEvents: rec.forSession(sessionID),
      logAfterWatermark: await readLog(client, sessionID, state.watermarks?.[key]),
      snapshot: await snapshot(client, sessionID, file),
      fileMtime: file && existsSync(file) ? statSync(file).mtimeMs : null,
    }
  }
  rec.stop()
  save(`observe-${label}.json`, out)
  console.log(
    JSON.stringify(
      Object.fromEntries(
        ["s1", "s1b", "s2", "s3", "s4", "s5"].filter((k) => out[k]).map((k) => [
          k,
          {
            newDurable: out[k].logAfterWatermark.filter((i: any) => i.type !== "log.synced").map((i: any) => `${i.seq}:${i.type}${i.reason ? "(" + i.reason + ")" : ""}`),
            outcome: out[k].snapshot.session.outcome,
            active: out[k].snapshot.active,
            pending: out[k].snapshot.pendingPermissions.length,
            file: out[k].snapshot.file,
          },
        ]),
      ),
      undefined,
      2,
    ),
  )
}

const mode = process.argv[2]
if (mode === "phase1") await phase1()
else if (mode === "phase2") await phase2()
else if (mode === "observe") await observe(process.argv[3] ?? "restart")
else if (mode === "pid") {
  const { file, info } = registration()
  console.log(JSON.stringify({ file: file.replace(PROFILE, "<profile>"), pid: info.pid, url: info.url, version: info.version }))
} else throw new Error("usage: phase1 | phase2 | observe <label> | pid")
process.exit(0)
