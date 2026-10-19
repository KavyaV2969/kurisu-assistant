import { Schema } from "effect"
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"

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
  fallbackExpression: Schema.String,
  prompts: Schema.Struct({
    core: Schema.String,
    chat: Schema.String,
    live: Schema.String,
    final: Schema.String,
  }),
})

export type PackManifest = typeof PackManifest.Type

export type LoadedPack = {
  readonly root: string
  readonly manifest: PackManifest
  readonly readPrompt: (name: keyof PackManifest["prompts"]) => string
  readonly resolveAsset: (relativePath: string) => string
}

function inside(root: string, relativePath: string): string {
  if (relativePath.length === 0 || isAbsolute(relativePath)) throw new Error("path escapes pack root")
  const full = resolve(root, relativePath)
  const rel = relative(root, full)

  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error("path escapes pack root")

  return full
}

/**
 * Loads and validates a character pack from `root`. Throws when the manifest is missing, invalid, or references a file
 * outside the pack root. Asset/prompt files are not read here; callers read them through the returned helpers.
 */
export function loadPack(root: string): LoadedPack {
  const resolvedRoot = realpathSync(root)
  const manifestPath = join(resolvedRoot, "manifest.json")
  const raw = JSON.parse(readFileSync(manifestPath, "utf8"))
  const manifest = Schema.decodeUnknownSync(PackManifest)(raw)

  if (!(manifest.fallbackExpression in manifest.expressions)) throw new Error("fallback expression is not declared")

  // SAFETY: `manifest.prompts` is the schema's fixed set of prompt keys, so mapping every entry keeps that key set.
  const resolvedPrompts = Object.fromEntries(
    Object.entries(manifest.prompts).map(([key, value]) => [key, inside(resolvedRoot, value)]),
  ) as Record<keyof PackManifest["prompts"], string>

  const resolveAsset = (relativePath: string) => inside(resolvedRoot, relativePath)

  const readPrompt = (name: keyof PackManifest["prompts"]) => readFileSync(resolvedPrompts[name], "utf8")

  return { root: resolvedRoot, manifest, readPrompt, resolveAsset }
}

/**
 * Discovers character packs under the given roots (directories containing pack folders with manifest.json).
 * Missing roots are ignored.
 */
export function discoverCharacterPacks(roots: readonly string[]): Array<{ root: string; manifest: PackManifest }> {
  const found: Array<{ root: string; manifest: PackManifest }> = []

  for (const root of roots) {
    let entries: string[]

    try {
      entries = readdirSync(root)
    } catch {
      continue
    }

    for (const entry of entries) {
      const candidate = resolve(root, entry)

      try {
        if (!statSync(candidate).isDirectory()) continue
        const pack = loadPack(candidate)
        found.push({ root: pack.root, manifest: pack.manifest })
      } catch {
        continue
      }
    }
  }

  return found
}