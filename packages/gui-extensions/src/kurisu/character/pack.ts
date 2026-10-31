import { Option, Schema } from "effect"
import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"

/**
 * A data-only character pack manifest. Prompt and asset paths are relative to the pack root and are validated to stay
 * inside it. No executable code is loaded.
 */
export const PackManifest = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  version: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  expressions: Schema.Record(Schema.String, Schema.String),
  fallbackExpression: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** Optional emoji stand-ins by expression id, shown when the expression has no usable art. Plain text only. */
  emoji: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  prompts: Schema.Struct({
    core: Schema.String,
    chat: Schema.String,
    live: Schema.String,
    final: Schema.String,
  }),
})

export type PackManifest = typeof PackManifest.Type

/** The four prompt documents a pack declares, by role. */
export type PromptName = keyof PackManifest["prompts"]

/** A loaded prompt set. `live` and `final` are absent when the narration mode is unavailable. */
export type PackPrompts = {
  readonly core: string
  readonly chat: string
  readonly live?: string
  readonly final?: string
}

/** The ordered prompt set; `core` is shared by every mode and the other three are selected by role. */
export const PromptNames = ["core", "chat", "live", "final"] as const satisfies ReadonlyArray<PromptName>

/** Bound on one prompt document, in UTF-8 bytes. A pack is rejected rather than truncated. */
export const PACK_PROMPT_BYTES = 32_768

/** Bound on all four prompt documents together, in UTF-8 bytes. */
export const PACK_PROMPTS_BYTES = 65_536

/** Bound on the manifest itself, in UTF-8 bytes. */
export const PACK_MANIFEST_BYTES = 65_536

/** Most packs a single discovery result can name; the reply reports `truncated` beyond this. */
export const PACK_INVENTORY_LIMIT = 64

/** Most directory entries one root contributes before discovery stops examining it. */
export const PACK_DISCOVERY_ENTRIES = 512

/** One expression id: a bounded, filesystem- and JSON-safe token used by the dialogue contract. */
const ExpressionId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/**
 * One emoji stand-in: 1–16 UTF-16 code units of pictographs and their joiners/modifiers, no letters, digits, markup or
 * URL characters. It is rendered as text, never as a path or image source.
 */
const PackEmoji = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️)+$/u

/** Bound on one declared asset path before it is resolved. */
const PACK_ASSET_PATH = 512

/**
 * Why a pack could not be read or used.
 * - `missing`: the pack root, manifest, or a declared prompt file does not exist.
 * - `invalid`: the manifest, a path, a prompt's encoding, or a required prompt's content is not acceptable.
 * - `unreadable`: a file exists but could not be read.
 * - `too-large`: a document exceeds its byte bound.
 * - `ambiguous`: more than one loaded pack matches a selection.
 */
export type PackErrorKind = "missing" | "invalid" | "unreadable" | "too-large" | "ambiguous"

/** A classified pack failure. Callers map `kind` to a stable Ipc rejection; the message never reaches the renderer. */
export class CharacterPackError extends Error {
  readonly kind: PackErrorKind

  constructor(kind: PackErrorKind, message: string) {
    super(message)
    this.name = "CharacterPackError"
    this.kind = kind
  }
}

/** A pack root and its decoded manifest. Reading this does not read prompt documents. */
export type PackHeader = {
  readonly root: string
  readonly manifest: PackManifest
}

/** A fully loaded pack: manifest, prompts and containment-checked asset resolution. */
export type LoadedPack = {
  readonly root: string
  readonly manifest: PackManifest
  readonly prompts: PackPrompts
}

const invalid = (message: string) => new CharacterPackError("invalid", message)

const inside = (root: string, relativePath: string): string => {
  const full = lexicalInside(root, relativePath)

  // `resolve` keeps a junction or symlink inside the root, so the real path must be checked again.
  let real: string

  try {
    real = realpathSync.native(full)
  } catch {
    throw new CharacterPackError("missing", "pack path does not exist")
  }

  const realRel = relative(root, real)

  if (realRel === "" || realRel.startsWith("..") || isAbsolute(realRel)) throw invalid("pack path escapes its root")

  return real
}

const lexicalInside = (root: string, relativePath: string): string => {
  if (relativePath.length === 0 || relativePath.includes("\0")) throw invalid("empty or invalid pack path")

  // Reject absolute and Windows drive-relative (`C:foo`) paths before resolving them against anything.
  if (isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) throw invalid("pack path is absolute")

  const full = resolve(root, relativePath)
  const rel = relative(root, full)

  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw invalid("pack path escapes its root")

  return full
}

const readBytes = (path: string, limit: number): Buffer => {
  const stats = statSync(path, { throwIfNoEntry: false })

  if (!stats) throw new CharacterPackError("missing", "pack file does not exist")

  if (!stats.isFile()) throw invalid("pack path is not a file")

  if (stats.size > limit) throw new CharacterPackError("too-large", "pack file exceeds its byte bound")

  try {
    return readFileSync(path)
  } catch {
    throw new CharacterPackError("unreadable", "pack file could not be read")
  }
}

const decodeUtf8 = (bytes: Buffer): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw invalid("pack file is not valid UTF-8")
  }
}

/**
 * Reads one pack's manifest and validates its declared paths, without reading prompt documents. Discovery uses this so
 * listing packs does not touch every prompt file; `loadPack` performs the full check before a pack is used.
 */
export function readPackManifest(root: string): PackHeader {
  let resolvedRoot: string

  try {
    resolvedRoot = realpathSync.native(root)
  } catch {
    throw new CharacterPackError("missing", "pack root does not exist")
  }

  const raw = decodeUtf8(readBytes(inside(resolvedRoot, "manifest.json"), PACK_MANIFEST_BYTES))
  let json: unknown

  try {
    json = JSON.parse(raw)
  } catch {
    throw invalid("manifest is not valid JSON")
  }

  const manifest = Schema.decodeUnknownOption(PackManifest, { onExcessProperty: "error" })(json)

  if (Option.isNone(manifest)) throw invalid("manifest does not match the pack schema")

  const value = manifest.value
  const expressions = Object.entries(value.expressions)

  if (expressions.length === 0) throw invalid("manifest declares no expressions")

  if (expressions.length > 64) throw invalid("manifest declares too many expressions")

  for (const [id, path] of expressions) {
    if (!ExpressionId.test(id)) throw invalid("expression id is not a bounded token")

    if (path.length === 0 || path.length > PACK_ASSET_PATH) throw invalid("expression path is empty or too long")

    lexicalInside(resolvedRoot, path)
  }

  // Membership must be an own key: `toString` or `constructor` is not a declared expression.
  if (!Object.hasOwn(value.expressions, value.fallbackExpression))
    throw invalid("fallback expression is not declared")

  for (const [id, glyph] of Object.entries(value.emoji ?? {})) {
    if (!Object.hasOwn(value.expressions, id)) throw invalid("emoji names an undeclared expression")

    if (glyph.length > 16 || !PackEmoji.test(glyph)) throw invalid("emoji is not a short pictographic stand-in")
  }

  for (const name of PromptNames) lexicalInside(resolvedRoot, value.prompts[name])

  return { root: resolvedRoot, manifest: value }
}

/**
 * Loads and validates a character pack from `root`: the manifest, every declared prompt path, and the four prompt
 * documents. `core` and `chat` must exist and be non-empty because Conversation mode cannot run without them; a missing
 * or empty `live`/`final` document makes only that narration mode unavailable, so chat history keeps working.
 */
export function loadPack(root: string): LoadedPack {
  const header = readPackManifest(root)

  const prompts: PackPrompts = {
    core: readPrompt(header.root, header.manifest.prompts.core),
    chat: readPrompt(header.root, header.manifest.prompts.chat),
    live: readOptionalPrompt(header.root, header.manifest.prompts.live),
    final: readOptionalPrompt(header.root, header.manifest.prompts.final),
  }

  const total = PromptNames.reduce(
    (sum, name) => sum + Buffer.byteLength(prompts[name] ?? "", "utf8"),
    0,
  )

  if (total > PACK_PROMPTS_BYTES) throw new CharacterPackError("too-large", "pack prompts exceed their byte bound")

  if (prompts.core.trim().length === 0) throw invalid("core prompt is empty")

  if (prompts.chat.trim().length === 0) throw invalid("chat prompt is empty")

  return { root: header.root, manifest: header.manifest, prompts }
}

/** True when the pack declares a usable prompt for `mode`. `core` and `chat` are always available in a loaded pack. */
export function promptAvailable(prompts: PackPrompts, mode: PromptName): boolean {
  if (mode === "core" || mode === "chat") return true

  return (prompts[mode]?.trim().length ?? 0) > 0
}

/** Resolves a pack-relative asset path, rejecting anything that leaves the pack after junctions and symlinks. */
export function resolveAsset(root: string, relativePath: string): string {
  return inside(root, relativePath)
}

/** Bound on one decoded image, before base64 and IPC metadata. Base64 of this stays below the 1 MiB IPC payload. */
export const PACK_IMAGE_BYTES = 524_288

/** Largest accepted PNG width or height. Larger art is declared unavailable rather than downscaled. */
export const PACK_IMAGE_DIMENSION = 4_096

/** Why one declared image cannot be delivered. */
export type PackAssetFailure =
  | "unknown-expression"
  | "missing"
  | "unreadable"
  | "too-large"
  | "too-large-dimensions"
  | "unsupported-format"

/** A bounded PNG payload for one expression, or the reason the renderer must show its placeholder instead. */
export type PackAsset =
  | {
      readonly result: "available"
      readonly mimeType: "image/png"
      readonly data: string
      readonly bytes: number
      readonly width: number
      readonly height: number
    }
  | {
      readonly result: "unavailable"
      readonly reason: PackAssetFailure
      readonly fallbackExpression: string
    }

const PngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** The empty IEND chunk every complete PNG ends with. */
const PngIend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])

const unavailable = (pack: LoadedPack, reason: PackAssetFailure): PackAsset => ({
  result: "unavailable",
  reason,
  fallbackExpression: pack.manifest.fallbackExpression,
})

/**
 * Reads one declared expression image through the manifest's own entry and repeated containment, then validates PNG
 * signature, byte bound and decoded dimensions. It returns bounded base64 for an IPC reply; it never accepts a
 * filesystem path, URL, SVG or script from the renderer.
 */
export function readPackAsset(pack: LoadedPack, expression: string): PackAsset {
  if (!Object.hasOwn(pack.manifest.expressions, expression)) return unavailable(pack, "unknown-expression")

  let bytes: Buffer

  try {
    bytes = readBytes(inside(pack.root, pack.manifest.expressions[expression]), PACK_IMAGE_BYTES)
  } catch (error) {
    if (!(error instanceof CharacterPackError)) return unavailable(pack, "unreadable")

    switch (error.kind) {
      case "missing":
        return unavailable(pack, "missing")
      case "too-large":
        return unavailable(pack, "too-large")
      case "unreadable":
        return unavailable(pack, "unreadable")
      case "invalid":
      case "ambiguous":
        return unavailable(pack, "unsupported-format")
    }
  }

  const size = pngSize(bytes)

  if (!size) return unavailable(pack, "unsupported-format")

  if (size.width > PACK_IMAGE_DIMENSION || size.height > PACK_IMAGE_DIMENSION)
    return unavailable(pack, "too-large-dimensions")

  return {
    result: "available",
    mimeType: "image/png",
    data: bytes.toString("base64"),
    bytes: bytes.length,
    width: size.width,
    height: size.height,
  }
}

/**
 * Structural PNG preflight: signature, IHDR dimensions, at least one IDAT chunk and the closing IEND. It does not
 * decode pixels; the renderer's image decode is still the final authority, and corrupt image data fails there.
 */
function pngSize(bytes: Buffer): { readonly width: number; readonly height: number } | undefined {
  if (bytes.length < 45) return undefined

  if (!PngSignature.every((value, index) => bytes[index] === value)) return undefined

  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") return undefined

  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)

  if (width === 0 || height === 0) return undefined

  // Image data must be present somewhere after IHDR; ancillary chunks such as PLTE may precede it.
  if (bytes.indexOf("IDAT", 33) < 0) return undefined

  if (!bytes.subarray(bytes.length - 12).equals(PngIend)) return undefined

  return { width, height }
}

/** Bytes read from the head of an image for the structural preflight; enough for IHDR and small ancillary chunks. */
const PACK_IMAGE_PREFLIGHT = 4_096

/**
 * A bounded structural preflight: presence, a complete PNG chunk layout and permitted dimensions. It does not decode
 * pixels, so listing proves a plausible file rather than renderable artwork; the renderer's decode selects fallback or
 * placeholder when image data is corrupt.
 */
export function hasPackAsset(pack: LoadedPack, expression: string): boolean {
  if (!Object.hasOwn(pack.manifest.expressions, expression)) return false

  try {
    const path = inside(pack.root, pack.manifest.expressions[expression])
    const stats = statSync(path)

    if (!stats.isFile() || stats.size < 45 || stats.size > PACK_IMAGE_BYTES) return false

    const head = Buffer.alloc(Math.min(PACK_IMAGE_PREFLIGHT, stats.size))
    const tail = Buffer.alloc(12)
    const descriptor = openSync(path, "r")

    try {
      readSync(descriptor, head, 0, head.length, 0)
      readSync(descriptor, tail, 0, 12, stats.size - 12)
    } finally {
      closeSync(descriptor)
    }

    const size = pngSize(Buffer.concat([head, tail]))

    return size !== undefined && size.width <= PACK_IMAGE_DIMENSION && size.height <= PACK_IMAGE_DIMENSION
  } catch {
    return false
  }
}

const readPrompt = (root: string, relativePath: string) => {
  const text = decodeUtf8(readBytes(inside(root, relativePath), PACK_PROMPT_BYTES))

  return text.endsWith("\n") ? text.slice(0, -1) : text
}

/** An optional narration prompt: absent, unreadable, malformed or oversized makes that mode unavailable, not the pack. */
const readOptionalPrompt = (root: string, relativePath: string): string | undefined => {
  try {
    return readPrompt(root, relativePath)
  } catch {
    return undefined
  }
}

/** Valid pack headers found under the effective roots, and whether a discovery or inventory bound cut the list short. */
export type CharacterPackInventory = {
  readonly packs: PackHeader[]
  readonly truncated: boolean
}

/**
 * Discovers character packs under the given roots (directories containing pack folders with manifest.json). Missing
 * roots and invalid packs are skipped. At most `PACK_DISCOVERY_ENTRIES` entries per root and `PACK_INVENTORY_LIMIT`
 * packs are examined, so a large or hostile directory cannot make listing unbounded. Results are ordered by id, then
 * version, then root, so listing is deterministic. `truncated` is true when a bound stopped discovery early.
 */
export function discoverCharacterPacks(roots: readonly string[]): CharacterPackInventory {
  const seen = new Set<string>()
  const found: PackHeader[] = []
  let truncated = false

  for (const root of roots) {
    let entries: string[]

    try {
      entries = readdirSync(root)
    } catch {
      continue
    }

    if (entries.length > PACK_DISCOVERY_ENTRIES) truncated = true

    for (const entry of entries.slice(0, PACK_DISCOVERY_ENTRIES)) {
      if (found.length >= PACK_INVENTORY_LIMIT) return { packs: sorted(found), truncated: true }

      const candidate = resolve(root, entry)

      try {
        if (!statSync(candidate).isDirectory()) continue
        const header = readPackManifest(candidate)

        if (seen.has(header.root)) continue
        seen.add(header.root)
        found.push(header)
      } catch {
        continue
      }
    }
  }

  return { packs: sorted(found), truncated }
}

const sorted = (packs: PackHeader[]) =>
  packs.toSorted(
    (a, b) =>
      a.manifest.id.localeCompare(b.manifest.id) ||
      a.manifest.version.localeCompare(b.manifest.version) ||
      a.root.localeCompare(b.root),
  )


export function matchingPacks(roots: readonly string[], id: string, version?: string) {
  const inventory = discoverCharacterPacks(roots)

  return {
    found: inventory.packs.filter(
      (entry) => entry.manifest.id === id && (version === undefined || entry.manifest.version === version),
    ),
    truncated: inventory.truncated,
  }
}

/**
 * Resolves one configured pack, requiring a unique match and a fully valid pack. A truncated discovery cannot prove
 * uniqueness: a duplicate may be hidden beyond the inventory bound, so resolution fails instead of guessing.
 */
export function resolvePack(roots: readonly string[], reference: { readonly id: string; readonly version?: string }): LoadedPack {
  const { found, truncated } = matchingPacks(roots, reference.id, reference.version)

  if (truncated) throw new CharacterPackError("ambiguous", "character pack uniqueness is unknown: discovery truncated")

  if (found.length === 0) throw new CharacterPackError("missing", "character pack not found")

  if (found.length > 1) throw new CharacterPackError("ambiguous", "character pack id is ambiguous")

  return loadPack(found[0].root)
}

/**
 * Where packs live. KURISU_CHARACTERS_DIR is an exclusive development override. A packaged app reads only its
 * bundled resource directory; a source run reads only cwd/characters. The launch directory never contributes persona
 * content to an installed build.
 */
export function packRoots(packaged: boolean): readonly string[] {
  const override = process.env.KURISU_CHARACTERS_DIR

  if (override) return [resolve(override)]

  if (packaged) return (process as unknown as { resourcesPath?: string }).resourcesPath ? [resolve((process as unknown as { resourcesPath: string }).resourcesPath, "characters")] : []

  return [resolve(process.cwd(), "characters")]
}
