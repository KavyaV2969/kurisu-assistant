import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { InvalidRequestError, ProviderNotFoundError } from "@opencode/protocol/errors"
import type { ServerEndpoints } from "../../sdk/main"
import { ServerId } from "../contract"
import {
  CHARACTER_MODEL_LIST,
  CHARACTER_PROVIDER_LIST,
  fetchCharacterModels,
  modelOption,
  saveCharacterProviderKey,
} from "./models"

beforeAll(() => GlobalRegistrator.unregister())
afterAll(() => GlobalRegistrator.register())

const servers: Array<ReturnType<typeof Bun.serve>> = []

afterEach(() => {
  servers.splice(0).forEach((server) => server.stop(true))
})

const serve = (fetch: (request: Request) => Response | Promise<Response>) => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch })
  servers.push(server)

  return server
}

const endpointsFor = (url: string): ServerEndpoints => ({
  get: (id) => (id === "sidecar" ? { id, url, headers: {}, local: true } : undefined),
})

describe("modelOption", () => {
  test("projects service model to option representation", () => {
    expect(
      modelOption({
        id: "gpt-4",
        providerID: "openai",
        name: "GPT-4",
        enabled: true,
      }),
    ).toEqual({
      providerID: "openai",
      modelID: "gpt-4",
      name: "GPT-4",
    })
  })
})

describe("fetchCharacterModels", () => {
  const localServer = ServerId.make("sidecar")

  test("returns unavailable when endpoint does not exist", async () => {
    const endpoints: ServerEndpoints = { get: () => undefined }
    const result = await fetchCharacterModels(endpoints, localServer, new AbortController().signal)

    expect(result).toEqual({ result: "unavailable" })
  })

  test("returns unavailable when model list endpoint fails", async () => {
    const stand = serve(() => new Response("failed", { status: 500 }))
    const endpoints = endpointsFor(stand.url.toString())
    const result = await fetchCharacterModels(endpoints, localServer, new AbortController().signal)

    expect(result).toEqual({ result: "unavailable" })
  })

  test("lists enabled models, execution fallback, and key-enabled providers", async () => {
    const stand = serve((req) => {
      const url = new URL(req.url)

      if (url.pathname === "/api/model")
        return Response.json({
          data: [
            { id: "m1", providerID: "p1", name: "Model 1", enabled: true },
            { id: "m2", providerID: "p1", name: "Model 2", enabled: false },
          ],
        })

      if (url.pathname === "/api/model/default")
        return Response.json({
          data: { id: "m1", providerID: "p1", name: "Model 1", enabled: true },
        })

      if (url.pathname === "/api/integration")
        return Response.json({
          data: [
            {
              id: "p1",
              name: "Provider 1",
              methods: [{ type: "key" }],
              connections: [{}],
            },
            {
              id: "p2",
              name: "Provider 2",
              methods: [{ type: "oauth" }],
              connections: [],
            },
          ],
        })

      return new Response("not found", { status: 404 })
    })

    const endpoints = endpointsFor(stand.url.toString())
    const result = await fetchCharacterModels(endpoints, localServer, new AbortController().signal)

    expect(result).toEqual({
      result: "listed",
      models: [{ providerID: "p1", modelID: "m1", name: "Model 1" }],
      truncated: false,
      providers: [{ id: "p1", name: "Provider 1", connected: true }],
      execution: { providerID: "p1", modelID: "m1", name: "Model 1" },
    })
  })

  test("defaults providers to empty array when integration endpoint fails", async () => {
    const stand = serve((req) => {
      const url = new URL(req.url)

      if (url.pathname === "/api/model")
        return Response.json({
          data: [{ id: "m1", providerID: "p1", name: "Model 1", enabled: true }],
        })
      if (url.pathname === "/api/model/default") return Response.json({ data: null })
      if (url.pathname === "/api/integration") return new Response("server error", { status: 500 })

      return new Response("not found", { status: 404 })
    })

    const endpoints = endpointsFor(stand.url.toString())
    const result = await fetchCharacterModels(endpoints, localServer, new AbortController().signal)

    expect(result).toEqual({
      result: "listed",
      models: [{ providerID: "p1", modelID: "m1", name: "Model 1" }],
      truncated: false,
      providers: [],
    })
  })

  test("truncates models when count exceeds CHARACTER_MODEL_LIST", async () => {
    const manyModels = Array.from({ length: CHARACTER_MODEL_LIST + 10 }, (_, index) => ({
      id: `m_${index}`,
      providerID: "p1",
      name: `Model ${index}`,
      enabled: true,
    }))

    const stand = serve((req) => {
      const url = new URL(req.url)

      if (url.pathname === "/api/model") return Response.json({ data: manyModels })
      if (url.pathname === "/api/model/default") return Response.json({ data: null })
      if (url.pathname === "/api/integration") return Response.json({ data: [] })

      return new Response("not found", { status: 404 })
    })

    const endpoints = endpointsFor(stand.url.toString())
    const result = await fetchCharacterModels(endpoints, localServer, new AbortController().signal)

    expect(result.result).toBe("listed")
    if (result.result === "listed") {
      expect(result.truncated).toBe(true)
      expect(result.models.length).toBe(CHARACTER_MODEL_LIST)
      expect(result.execution).toBeUndefined()
    }
  })
})

describe("saveCharacterProviderKey", () => {
  const localServer = ServerId.make("sidecar")

  test("returns rejected unavailable when endpoint is missing", async () => {
    const endpoints: ServerEndpoints = { get: () => undefined }
    const result = await saveCharacterProviderKey(
      endpoints,
      localServer,
      { providerID: "p1", key: "secret" },
      new AbortController().signal,
    )

    expect(result).toEqual({ result: "rejected", reason: "unavailable" })
  })

  test("saves key when provider exists", async () => {
    const stand = serve((req) => {
      const url = new URL(req.url)

      if (req.method === "GET" && url.pathname === "/api/provider/p1")
        return Response.json({ data: { id: "p1", integrationID: "int_1" } })

      if (req.method === "POST" && url.pathname === "/api/integration/int_1/connect/key")
        return new Response(null, { status: 204 })

      return new Response("not found", { status: 404 })
    })

    const endpoints = endpointsFor(stand.url.toString())
    const result = await saveCharacterProviderKey(
      endpoints,
      localServer,
      { providerID: "p1", key: "secret" },
      new AbortController().signal,
    )

    expect(result).toEqual({ result: "saved" })
  })

  test("falls back to integration lookup when provider is missing", async () => {
    const stand = serve((req) => {
      const url = new URL(req.url)

      if (req.method === "GET" && url.pathname === "/api/provider/p_unknown")
        return Response.json(new ProviderNotFoundError({ providerID: "p_unknown", message: "not found" }), {
          status: 404,
        })

      if (req.method === "GET" && url.pathname === "/api/integration/p_unknown")
        return Response.json({ data: { id: "p_unknown" } })

      if (req.method === "POST" && url.pathname === "/api/integration/p_unknown/connect/key")
        return new Response(null, { status: 204 })

      return new Response("not found", { status: 404 })
    })

    const endpoints = endpointsFor(stand.url.toString())
    const result = await saveCharacterProviderKey(
      endpoints,
      localServer,
      { providerID: "p_unknown", key: "secret" },
      new AbortController().signal,
    )

    expect(result).toEqual({ result: "saved" })
  })

  test("rejects with provider-unknown when provider and fallback integration do not exist", async () => {
    const stand = serve((req) => {
      const url = new URL(req.url)

      if (req.method === "GET" && url.pathname === "/api/provider/p_missing")
        return Response.json(new ProviderNotFoundError({ providerID: "p_missing", message: "not found" }), {
          status: 404,
        })

      return Response.json(new InvalidRequestError({ message: "not found" }), { status: 400 })
    })
    const endpoints = endpointsFor(stand.url.toString())

    const result = await saveCharacterProviderKey(
      endpoints,
      localServer,
      { providerID: "p_missing", key: "secret" },
      new AbortController().signal,
    )

    expect(result).toEqual({ result: "rejected", reason: "provider-unknown" })
  })

  test("returns rejected refused when connect key call is refused", async () => {
    const stand = serve((req) => {
      const url = new URL(req.url)

      if (req.method === "GET" && url.pathname === "/api/provider/p1")
        return Response.json({ data: { id: "p1" } })

      if (req.method === "POST" && url.pathname === "/api/integration/p1/connect/key")
        return Response.json(new InvalidRequestError({ message: "invalid key" }), { status: 400 })

      return new Response("not found", { status: 404 })
    })

    const endpoints = endpointsFor(stand.url.toString())
    const result = await saveCharacterProviderKey(
      endpoints,
      localServer,
      { providerID: "p1", key: "secret" },
      new AbortController().signal,
    )

    expect(result).toEqual({ result: "rejected", reason: "refused" })
  })
})
