import { describe, expect, test } from "bun:test"
import { generateCharacterText } from "./provider"

const endpoint = { get: () => ({ url: "http://example.test", headers: {} }) } as never

describe("character provider", () => {
  test("rejects empty prompt as oversized-input", async () => {
    let thrown: unknown
    try {
      await generateCharacterText({ endpoints: endpoint, server: "sidecar" as never, prompt: "" })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("oversized-input")
  })

  test("reports endpoint-unavailable without an endpoint", async () => {
    let thrown: unknown
    try {
      await generateCharacterText({ endpoints: { get: () => undefined } as never, server: "sidecar" as never, prompt: "hello" })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("endpoint-unavailable")
  })

  test("maps a 400 response to unsupported-model", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ _tag: "InvalidRequestError", message: "bad model" }), { status: 400, headers: { "content-type": "application/json" } })
    let thrown: unknown
    try {
      await generateCharacterText({ endpoints: endpoint, server: "sidecar" as never, prompt: "hello", fetch: fetchImpl })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("unsupported-model")
  })

  test("maps a 503 response to provider-error", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ _tag: "ServiceUnavailableError", message: "boom" }), { status: 503, headers: { "content-type": "application/json" } })
    let thrown: unknown
    try {
      await generateCharacterText({ endpoints: endpoint, server: "sidecar" as never, prompt: "hello", fetch: fetchImpl })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("provider-error")
  })

  test("maps a 503 credential failure to authentication-failed", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ _tag: "ServiceUnavailableError", message: "missing credentials" }), { status: 503, headers: { "content-type": "application/json" } })
    let thrown: unknown
    try {
      await generateCharacterText({ endpoints: endpoint, server: "sidecar" as never, prompt: "hello", fetch: fetchImpl })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("authentication-failed")
  })

  test("returns text on success and sends no tools", async () => {
    let body: unknown
    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = init?.body ? JSON.parse(String(init.body)) : undefined
      return new Response(JSON.stringify({ data: { text: "pong" } }), { status: 200, headers: { "content-type": "application/json" } })
    }
    const result = await generateCharacterText({ endpoints: endpoint, server: "sidecar" as never, prompt: "ping", fetch: fetchImpl })
    expect(result.text).toBe("pong")
    expect((body as { prompt?: string })?.prompt).toBe("ping")
    expect((body as { tools?: unknown })?.tools).toBeUndefined()
  })

  test("times out when the server is slow", async () => {
    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) reject(signal.reason ?? new DOMException("aborted", "AbortError"))
        signal?.addEventListener("abort", () => reject(signal.reason ?? new DOMException("aborted", "AbortError")))
      })
    let thrown: unknown
    try {
      await generateCharacterText({
        endpoints: endpoint,
        server: "sidecar" as never,
        prompt: "ping",
        fetch: fetchImpl,
        timeoutMs: 10,
      })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("timeout")
  })

  test("aborts before the response arrives", async () => {
    const controller = new AbortController()
    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) reject(signal.reason ?? new DOMException("aborted", "AbortError"))
        signal?.addEventListener("abort", () => reject(signal.reason ?? new DOMException("aborted", "AbortError")))
      })
    controller.abort()
    let thrown: unknown
    try {
      await generateCharacterText({
        endpoints: endpoint,
        server: "sidecar" as never,
        prompt: "ping",
        fetch: fetchImpl,
        signal: controller.signal,
      })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("cancelled")
  })
})