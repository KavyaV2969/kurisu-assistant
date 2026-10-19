// Reconnecting public-event recorder that spans service restarts. Re-reads the registration (credential may change)
// before each attempt, records connects/disconnects, and appends compact events to out/watch.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { OpenCode } from "../../../../../packages/client/src/promise/index.ts"

const ROOT = process.env.KURISU_DEV_ROOT ?? (() => { throw new Error("set KURISU_DEV_ROOT to the disposable profile") })()
const REG = join(ROOT, "desktop-test-root", "desktop", "opencode", "service-local.json")
const OUT = join(process.env.KURISU_EVIDENCE_OUT ?? join(ROOT, "m1-out"), "watch.jsonl")
mkdirSync(join(OUT, ".."), { recursive: true })
const until = Date.now() + Number(process.argv[2] ?? 600) * 1000
const write = (value: object) => appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), ...value }) + "\n")

while (Date.now() < until) {
  if (!existsSync(REG)) {
    await Bun.sleep(250)
    continue
  }
  const info = JSON.parse(readFileSync(REG, "utf8"))
  const client = OpenCode.make({
    baseUrl: "http://127.0.0.1:3084",
    headers: { authorization: `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}` },
  })
  try {
    for await (const event of client.event.subscribe()) {
      const d: any = (event as any).data ?? {}
      if (event.type.endsWith(".delta") || event.type === "session.usage.updated") continue
      write({
        servicePid: info.pid,
        id: (event as any).id,
        type: event.type,
        seq: (event as any).durable?.seq,
        sessionID: d.sessionID ?? d.form?.sessionID,
        reason: d.reason,
        requestID: event.type === "permission.asked" ? d.id : d.requestID,
        reply: d.reply,
        error: d.error,
        name: d.name,
        toolCallID: event.type.startsWith("session.tool") ? d.id : undefined,
        synthetic: event.type === "session.synthetic" ? { description: d.description, metadata: d.metadata } : undefined,
        item: d.item ? { type: d.item.type, delivery: d.item.delivery } : undefined,
        inboxID: d.inboxID,
        assistantMessageID: d.assistantMessageID,
      })
    }
    write({ type: "watch.stream-ended", servicePid: info.pid })
  } catch (error: any) {
    write({ type: "watch.stream-error", servicePid: info.pid, error: String(error?.message ?? error).slice(0, 160) })
  }
  await Bun.sleep(100)
}
