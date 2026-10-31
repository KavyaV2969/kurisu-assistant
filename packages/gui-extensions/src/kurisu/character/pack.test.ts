import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import {
  CharacterPackError,
  PACK_IMAGE_BYTES,
  PACK_IMAGE_DIMENSION,
  PACK_PROMPT_BYTES,
  PACK_PROMPTS_BYTES,
  PromptNames,
  discoverCharacterPacks,
  hasPackAsset,
  loadPack,
  promptAvailable,
  matchingPacks,
  packRoots,
  readPackAsset,
  readPackManifest,
  resolveAsset,
  resolvePack,
} from "./pack"
import type { PackManifest, PromptName } from "./pack"

const roots: string[] = []

afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

const temp = () => {
  const root = mkdtempSync(join(tmpdir(), "kurisu-pack-"))
  roots.push(root)

  return root
}

const manifest = (overrides: Partial<PackManifest> = {}): PackManifest => ({
  schemaVersion: 1,
  id: "fixture",
  name: "Fixture",
  version: "1.0.0",
  expressions: { neutral: "expressions/neutral.png" },
  fallbackExpression: "neutral",
  prompts: { core: "core.md", chat: "chat.md", live: "live.md", final: "final.md" },
  ...overrides,
})

type PromptFiles = Partial<Record<PromptName, string | Buffer | undefined>>

const writePack = (
  root: string,
  options: { manifest?: PackManifest; manifestText?: string; prompts?: PromptFiles } = {},
) => {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, "manifest.json"), options.manifestText ?? JSON.stringify(options.manifest ?? manifest()))
  const files: PromptFiles = { core: "CORE", chat: "CHAT", live: "LIVE", final: "FINAL", ...options.prompts }

  for (const name of PromptNames) {
    const content = files[name]

    if (content === undefined) continue

    writeFileSync(join(root, `${name}.md`), content)
  }

  return root
}

const kindOf = (run: () => void) => {
  try {
    run()

    return "ok"
  } catch (error) {
    return error instanceof CharacterPackError ? error.kind : "unknown"
  }
}

/** A minimal PNG header with real dimensions; the reader validates signature and IHDR without decoding pixels. */
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index

  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1

  return value >>> 0
})

const crc32 = (bytes: Buffer) => {
  let crc = 0xffffffff

  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8)

  return (crc ^ 0xffffffff) >>> 0
}

const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))

  return Buffer.concat([length, body, crc])
}

/** A real, decodable RGBA PNG, so packing tests prove a file the renderer can display. */
const png = (width: number, height: number) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const pixels = Buffer.alloc((width * 4 + 1) * height)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

describe("character pack", () => {
  test("loads the manifest and all four prompts", () => {
    const pack = loadPack(writePack(join(temp(), "pack")))

    expect(pack.manifest.id).toBe("fixture")
    expect(pack.prompts).toEqual({ core: "CORE", chat: "CHAT", live: "LIVE", final: "FINAL" })
  })

  test("strips one trailing newline from each prompt", () => {
    const pack = loadPack(writePack(join(temp(), "pack"), { prompts: { core: "CORE\n", chat: "CHAT\n\n" } }))

    expect(pack.prompts.core).toBe("CORE")
    expect(pack.prompts.chat).toBe("CHAT\n")
  })

  test("reads a manifest without touching prompt files, while loading requires them", () => {
    const root = writePack(join(temp(), "pack"), {
      prompts: { core: undefined, chat: undefined, live: undefined, final: undefined },
    })

    expect(readPackManifest(root).manifest.id).toBe("fixture")
    expect(kindOf(() => loadPack(root))).toBe("missing")
  })

  test("reports a missing root or manifest", () => {
    expect(kindOf(() => loadPack(join(temp(), "absent")))).toBe("missing")
    expect(kindOf(() => loadPack(temp()))).toBe("missing")
  })

  test("rejects a manifest that does not match the schema", () => {
    expect(kindOf(() => loadPack(writePack(join(temp(), "pack"), { manifestText: "{}" })))).toBe("invalid")
    expect(kindOf(() => loadPack(writePack(join(temp(), "pack"), { manifestText: "not json" })))).toBe("invalid")
  })

  test("rejects a fallback expression that is not an own key", () => {
    const root = writePack(join(temp(), "pack"), { manifest: manifest({ fallbackExpression: "smug" }) })
    const inherited = writePack(join(temp(), "inherited"), { manifest: manifest({ fallbackExpression: "toString" }) })

    expect(kindOf(() => loadPack(root))).toBe("invalid")
    expect(kindOf(() => loadPack(inherited))).toBe("invalid")
  })

  test("accepts emoji stand-ins for declared expressions and rejects any other text", () => {
    const root = writePack(join(temp(), "ok"), {
      manifest: manifest({ expressions: { neutral: "n.png", smug: "s.png" }, emoji: { neutral: "😐", smug: "😏" } }),
    })

    expect(readPackManifest(root).manifest.emoji).toEqual({ neutral: "😐", smug: "😏" })

    const cases: Array<Record<string, string>> = [
      { worried: "😟" },
      { neutral: "ab" },
      { neutral: "1" },
      { neutral: "https://x" },
      { neutral: "" },
      { neutral: "😐".repeat(9) },
    ]

    cases.forEach((emoji, index) => {
      const bad = writePack(join(temp(), `bad-${index}`), { manifest: manifest({ emoji }) })
      expect(kindOf(() => readPackManifest(bad))).toBe("invalid")
    })
  })

  test("validates every expression id and every declared asset path before prompt files are read", () => {
    const badId = writePack(join(temp(), "bad-id"), {
      manifest: manifest({ expressions: { "not a token": "expressions/a.png" } }),
    })

    const escaping = writePack(join(temp(), "escaping"), {
      manifest: manifest({ expressions: { neutral: "../outside.png" } }),
    })

    const empty = writePack(join(temp(), "empty"), {
      manifest: manifest({ expressions: {} }),
    })

    const tooMany = writePack(join(temp(), "many"), {
      manifest: manifest({
        expressions: Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`e${index}`, `expressions/${index}.png`])),
      }),
    })

    for (const root of [badId, escaping, empty, tooMany]) expect(kindOf(() => loadPack(root))).toBe("invalid")
  })

  test("rejects an expression asset path that is absolute or too long", () => {
    const absolute = writePack(join(temp(), "absolute"), {
      manifest: manifest({ expressions: { neutral: join(temp(), "neutral.png") } }),
    })

    const long = writePack(join(temp(), "long"), {
      manifest: manifest({ expressions: { neutral: `expressions/${"x".repeat(600)}.png` } }),
    })

    expect(kindOf(() => loadPack(absolute))).toBe("invalid")
    expect(kindOf(() => loadPack(long))).toBe("invalid")
  })

  test("rejects empty core and chat prompts but allows empty narration prompts", () => {
    expect(kindOf(() => loadPack(writePack(join(temp(), "a"), { prompts: { core: "  " } })))).toBe("invalid")
    expect(kindOf(() => loadPack(writePack(join(temp(), "b"), { prompts: { chat: "" } })))).toBe("invalid")

    const pack = loadPack(writePack(join(temp(), "c"), { prompts: { live: "", final: "" } }))
    expect(pack.prompts.live).toBe("")
    expect(pack.prompts.final).toBe("")
  })

  test("rejects every declared path that escapes the pack", () => {
    const root = writePack(join(temp(), "pack"), {
      manifest: manifest({
        prompts: { core: "../outside.md", chat: "chat.md", live: "live.md", final: "final.md" },
      }),
    })

    expect(kindOf(() => loadPack(root))).toBe("invalid")
    expect(kindOf(() => resolveAsset(root, "../outside.png"))).toBe("invalid")
    expect(kindOf(() => resolveAsset(root, join(temp(), "absolute.png")))).toBe("invalid")
    expect(kindOf(() => resolveAsset(root, "C:outside.png"))).toBe("invalid")
    expect(kindOf(() => resolveAsset(root, ""))).toBe("invalid")
  })

  test("rejects a junction that leaves the pack even though its lexical path stays inside", () => {
    const base = temp()
    const outside = join(base, "outside")
    mkdirSync(outside)
    writeFileSync(join(outside, "secret.md"), "SECRET")

    const root = writePack(join(base, "pack"), {
      manifest: manifest({
        prompts: { core: "linked/secret.md", chat: "chat.md", live: "live.md", final: "final.md" },
      }),
    })

    symlinkSync(outside, join(root, "linked"), "junction")

    expect(kindOf(() => loadPack(root))).toBe("invalid")
    expect(kindOf(() => resolveAsset(root, "linked/secret.md"))).toBe("invalid")
  })

  test("rejects an oversized prompt instead of truncating it", () => {
    const root = writePack(join(temp(), "pack"), { prompts: { core: "x".repeat(PACK_PROMPT_BYTES + 1) } })

    expect(kindOf(() => loadPack(root))).toBe("too-large")
  })

  test("rejects prompts that are individually valid but exceed the total bound", () => {
    const chunk = "x".repeat(PACK_PROMPTS_BYTES / 4 + 1)

    const root = writePack(join(temp(), "pack"), {
      prompts: { core: chunk, chat: chunk, live: chunk, final: chunk },
    })

    expect(kindOf(() => loadPack(root))).toBe("too-large")
  })

  test("rejects invalid UTF-8", () => {
    const root = writePack(join(temp(), "pack"), { prompts: { core: Buffer.from([0xff, 0xfe, 0x00]) } })

    expect(kindOf(() => loadPack(root))).toBe("invalid")
  })

  test("resolves an asset that really exists inside the pack", () => {
    const root = writePack(join(temp(), "pack"))
    mkdirSync(join(root, "expressions"))
    writeFileSync(join(root, "expressions", "neutral.png"), "png")

    expect(resolveAsset(root, "expressions/neutral.png")).toBe(join(root, "expressions", "neutral.png"))
  })

  test("a missing live or final prompt makes only that mode unavailable", () => {
    const root = writePack(join(temp(), "pack"), { prompts: { live: undefined, final: undefined } })
    const pack = loadPack(root)

    expect(promptAvailable(pack.prompts, "chat")).toBe(true)
    expect(promptAvailable(pack.prompts, "live")).toBe(false)
    expect(promptAvailable(pack.prompts, "final")).toBe(false)
    expect(pack.prompts.live).toBeUndefined()
  })

  test("reads one declared PNG with dimensions and reports unavailable art explicitly", () => {
    const root = writePack(join(temp(), "pack"))
    mkdirSync(join(root, "expressions"))
    writeFileSync(join(root, "expressions", "neutral.png"), png(2, 3))
    const pack = loadPack(root)

    expect(hasPackAsset(pack, "neutral")).toBe(true)
    expect(readPackAsset(pack, "neutral")).toMatchObject({
      result: "available",
      mimeType: "image/png",
      width: 2,
      height: 3,
      bytes: png(2, 3).length,
    })
    expect(readPackAsset(pack, "missing")).toMatchObject({
      result: "unavailable",
      reason: "unknown-expression",
      fallbackExpression: "neutral",
    })

    const absent = loadPack(writePack(join(temp(), "absent")))
    expect(readPackAsset(absent, "neutral")).toMatchObject({ result: "unavailable", reason: "missing" })
  })

  test("rejects unsupported, oversized and over-dimension art without throwing", () => {
    const root = writePack(join(temp(), "pack"))
    mkdirSync(join(root, "expressions"))
    writeFileSync(join(root, "expressions", "neutral.png"), "not a png")
    const pack = loadPack(root)

    expect(readPackAsset(pack, "neutral")).toMatchObject({ result: "unavailable", reason: "unsupported-format" })

    writeFileSync(join(root, "expressions", "neutral.png"), png(1, 1).subarray(0, 33))
    expect(hasPackAsset(pack, "neutral")).toBe(false)
    expect(readPackAsset(pack, "neutral")).toMatchObject({ result: "unavailable", reason: "unsupported-format" })

    writeFileSync(join(root, "expressions", "neutral.png"), png(PACK_IMAGE_DIMENSION + 1, 1))
    expect(readPackAsset(pack, "neutral")).toMatchObject({ result: "unavailable", reason: "too-large-dimensions" })

    writeFileSync(join(root, "expressions", "neutral.png"), Buffer.concat([png(1, 1), Buffer.alloc(PACK_IMAGE_BYTES)]))
    expect(readPackAsset(pack, "neutral")).toMatchObject({ result: "unavailable", reason: "too-large" })
  })

  test("discovers valid packs, skips invalid ones, dedupes roots and orders the result", () => {
    const base = temp()
    writePack(join(base, "b"), { manifest: manifest({ id: "b" }) })
    writePack(join(base, "a"), { manifest: manifest({ id: "a" }) })
    writePack(join(base, "bad"), { manifestText: "{}" })
    mkdirSync(join(base, "empty"))
    writeFileSync(join(base, "file"), "")

    const inventory = discoverCharacterPacks([base, base])

    expect(inventory.packs.map((entry) => entry.manifest.id)).toEqual(["a", "b"])
    expect(inventory.truncated).toBe(false)
    expect(discoverCharacterPacks([join(base, "absent")])).toEqual({ packs: [], truncated: false })
  })

  test("bounds a large inventory and reports truncation", () => {
    const base = temp()

    for (let index = 0; index < 65; index++)
      writePack(join(base, `pack-${index}`), { manifest: manifest({ id: `pack-${String(index).padStart(2, "0")}` }) })

    const inventory = discoverCharacterPacks([base])

    expect(inventory.packs).toHaveLength(64)
    expect(inventory.truncated).toBe(true)
  })
})

describe("pack resolution and environment roots", () => {
  test("packRoots returns cwd/characters for source runs and empty or resourcesPath for packaged", () => {
    expect(packRoots(false)).toEqual([join(process.cwd(), "characters")])
    expect(packRoots(true)).toEqual([])
  })

  test("matchingPacks and resolvePack resolve a unique pack and throw on missing or ambiguous", () => {
    const base = temp()
    writePack(join(base, "p1"), { manifest: manifest({ id: "my-pack", version: "1.0.0" }) })

    const matched = matchingPacks([base], "my-pack", "1.0.0")
    expect(matched.found).toHaveLength(1)
    expect(matched.truncated).toBe(false)

    const resolved = resolvePack([base], { id: "my-pack", version: "1.0.0" })
    expect(resolved.manifest.id).toBe("my-pack")

    expect(() => resolvePack([base], { id: "nonexistent", version: "1.0.0" })).toThrow(CharacterPackError)

    const secondBase = temp()
    writePack(join(secondBase, "p1_dup"), { manifest: manifest({ id: "my-pack", version: "1.0.0" }) })
    expect(() => resolvePack([base, secondBase], { id: "my-pack", version: "1.0.0" })).toThrow(CharacterPackError)
  })
})
