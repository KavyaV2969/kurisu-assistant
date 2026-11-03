import { expect, test } from "bun:test"
import { createQuitService } from "./quit-service"

const harness = (options: { sessions?: string[][]; status?: number; noEndpoint?: boolean }) => {
  const calls: string[] = []
  const lists = [...(options.sessions ?? [[]])]

  const service = createQuitService({
    endpoint: () => (options.noEndpoint ? undefined : { url: "http://127.0.0.1:1", headers: { authorization: "test" } }),
    stop: async () => void calls.push("stop"),
    // SAFETY: the service only ever calls fetch with a URL and these init fields.
    fetch: (async (url: URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        calls.push(`interrupt ${url.pathname}`)

        return Response.json({ interrupted: true })
      }

      const next = lists.length > 1 ? lists.shift() : lists[0]

      return Response.json({ data: Object.fromEntries((next ?? []).map((id) => [id, { type: "running" }])) }, {
        status: options.status ?? 200,
      })
    }) as typeof fetch,
  })

  return { service, calls }
}

test("busy reads the service's own list of active sessions", async () => {
  expect(await harness({ sessions: [[]] }).service.busy()).toBe(false)
  expect(await harness({ sessions: [["a"]] }).service.busy()).toBe(true)
})

test("a service that cannot say is unknown, not idle", async () => {
  expect(await harness({ status: 500 }).service.busy()).toBeUndefined()
  expect(await harness({ noEndpoint: true }).service.busy()).toBeUndefined()
})

test("nothing active: there is nothing to end", async () => {
  const { service, calls } = harness({ sessions: [[]] })

  await service.end()
  expect(calls).toEqual([])
})

test("active work is interrupted and settled, so it cannot resume at the next start", async () => {
  const { service, calls } = harness({ sessions: [["a", "b/c"], ["b/c"], []] })

  await service.end()
  expect(calls).toEqual(["interrupt /api/session/a/interrupt", "interrupt /api/session/b%2Fc/interrupt"])
})

test("work that will not end is reported", async () => {
  const { service, calls } = harness({ sessions: [["a"]] })

  await expect(service.end()).rejects.toThrow("still active")
  expect(calls).toEqual(["interrupt /api/session/a/interrupt"])
})

test("stop stops the process and asks the service nothing", async () => {
  const { service, calls } = harness({ sessions: [["a"]] })

  await service.stop()
  expect(calls).toEqual(["stop"])
})
