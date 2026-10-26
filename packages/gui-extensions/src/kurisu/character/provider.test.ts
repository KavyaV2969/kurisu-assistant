import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { InvalidRequestError, ServiceUnavailableError, UnauthorizedError } from "@opencode/protocol/errors"
import type { ServerEndpoints } from "../../sdk/main"
import { ServerId } from "../contract"
import { CharacterGenerationError, generateCharacterText } from "./provider"
import type { CharacterGenerationRequest } from "./provider"

// Main-process code runs on the runtime's own fetch, Response and AbortSignal, as Electron's main process does.
beforeAll(() => GlobalRegistrator.unregister())

afterAll(() => GlobalRegistrator.register())

const servers: Array<ReturnType<typeof Bun.serve>> = []

afterEach(() => {
  servers.splice(0).forEach((server) => server.stop(true))
})

/** A real loopback service, so every request crosses an actual HTTP boundary through the real client. */
const serve = (fetch: (request: Request) => Response | Promise<Response>) => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch })
  servers.push(server)

  return server
}

const server = ServerId.make("sidecar")

const endpointsFor = (url: string, headers: Record<string, string> = {}): ServerEndpoints => ({
  get: (id) => (id === "sidecar" ? { id, url, headers, local: true } : undefined),
})

/** A generate-route reply: the success envelope or a declared error body. */
type WireBody =
  | { readonly data: { readonly text: unknown } }
  | { readonly _tag?: string; readonly message: string; readonly service?: string }

const json = (body: WireBody, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const request = (overrides: Partial<CharacterGenerationRequest> & Pick<CharacterGenerationRequest, "endpoints">) =>
  ({ server, prompt: "ping", ...overrides }) satisfies CharacterGenerationRequest

const kindOf = async (input: CharacterGenerationRequest) => {
  try {
    await generateCharacterText(input)

    return "ok"
  } catch (error) {
    return error instanceof CharacterGenerationError ? error.kind : "unknown"
  }
}

describe("character provider", () => {
  test("rejects empty input before any request", async () => {
    let called = false

    const stand = serve(() => {
      called = true

      return json({ data: { text: "pong" } })
    })

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin), prompt: "" }))).toBe("empty-input")
    expect(called).toBe(false)
  })

  test("rejects input above the boundary before any request", async () => {
    let called = false

    const stand = serve(() => {
      called = true

      return json({ data: { text: "pong" } })
    })

    expect(
      await kindOf(request({ endpoints: endpointsFor(stand.url.origin), prompt: "hello", maxPromptChars: 4 })),
    ).toBe("oversized-input")
    expect(called).toBe(false)
  })

  test("reports endpoint-unavailable without requesting anything", async () => {
    expect(await kindOf(request({ endpoints: { get: () => undefined }, prompt: "hello" }))).toBe(
      "endpoint-unavailable",
    )
  })

  test("maps a declared 400 model error to unsupported-model", async () => {
    const stand = serve(() => json(InvalidRequestError.make({ message: "Model unavailable" }), 400))

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin) }))).toBe("unsupported-model")
  })

  test("maps a declared 401 to authentication-failed", async () => {
    const stand = serve(() => json(UnauthorizedError.make({ message: "Unauthorized" }), 401))

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin) }))).toBe("authentication-failed")
  })

  test("maps an undeclared 403 to authentication-failed", async () => {
    const stand = serve(() => json({ message: "Forbidden" }, 403))

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin) }))).toBe("authentication-failed")
  })

  test("maps a 503 with a missing-credentials message to authentication-failed", async () => {
    const stand = serve(() =>
      json(
        ServiceUnavailableError.make({
          message: "Generation credentials are unavailable",
          service: "provider",
        }),
        503,
      ),
    )

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin) }))).toBe("authentication-failed")
  })

  test("maps any other 503 to provider-error", async () => {
    const stand = serve(() =>
      json(ServiceUnavailableError.make({ message: "Provider is overloaded", service: "provider" }), 503),
    )

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin) }))).toBe("provider-error")
  })

  test("maps a malformed success body to provider-error", async () => {
    const stand = serve(() => json({ data: { text: 42 } }))

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin) }))).toBe("provider-error")
  })

  test("times out a server that never answers", async () => {
    const stand = serve(() => new Promise<Response>(() => undefined))

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin), timeoutMs: 25 }))).toBe("timeout")
  })

  test("an already-aborted caller is cancelled without waiting", async () => {
    const stand = serve(() => json({ data: { text: "pong" } }))
    const controller = new AbortController()
    controller.abort()

    expect(await kindOf(request({ endpoints: endpointsFor(stand.url.origin), signal: controller.signal }))).toBe(
      "cancelled",
    )
  })

  test("aborting while the response is outstanding is cancelled", async () => {
    const stand = serve(() => new Promise<Response>(() => undefined))
    const controller = new AbortController()
    const pending = kindOf(request({ endpoints: endpointsFor(stand.url.origin), signal: controller.signal }))

    setTimeout(() => controller.abort(), 10)

    expect(await pending).toBe("cancelled")
  })

  test("sends the model reference and exposes no tools", async () => {
    let body: unknown

    const stand = serve(async (incoming) => {
      body = await incoming.json()

      return json({ data: { text: "pong" } })
    })

    const result = await generateCharacterText(
      request({
        endpoints: endpointsFor(stand.url.origin),
        model: { providerID: "luna", modelID: "luna-chat" },
      }),
    )

    expect(result.text).toBe("pong")
    expect(body).toEqual({ prompt: "ping", model: { providerID: "luna", id: "luna-chat" } })
    expect(body).not.toHaveProperty("tools")
    expect(body).not.toHaveProperty("tool_choice")
  })
})
