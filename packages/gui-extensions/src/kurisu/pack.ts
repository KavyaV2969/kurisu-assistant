import { Option, Schema } from "effect"
import { expressions, type Expression } from "./model"

/**
 * A character pack's presentation data as the view uses it. Packs are data only: the view shows images from inside the
 * pack and never a URL from a manifest or model output.
 */
export interface Pack {
  /** The pack's identity; a new identity remounts the portrait, so no state of the old character carries over. */
  readonly id: string
  /** The pack's version, or "unversioned" without a manifest. */
  readonly version: string
  /** The character's display name, when the manifest gives one. */
  readonly name: string | undefined
  /** The expression shown when a requested one has no image. */
  readonly fallback: Expression
  /** Image URLs by expression. Missing expressions show the fallback, then the text placeholder. */
  readonly images: Partial<Record<Expression, string>>
}

/** The manifest fields the view reads. B owns the full manifest; unknown fields are ignored. */
const Manifest = Schema.Struct({
  schema: Schema.Literal(1),
  id: Schema.String,
  version: Schema.String,
  name: Schema.optional(Schema.String),
  fallback: Schema.String,
  expressions: Schema.Record(Schema.String, Schema.String),
})

const isExpression = (value: string): value is Expression => expressions.some((item) => item === value)

// Expression files: a known expression name, a supported raster format, directly inside `expressions/`.
const file = /^expressions\/([a-z]+)\.(png|webp)$/

/**
 * Resolves a pack from its manifest text and the image files that exist inside it. Without a valid manifest it uses
 * the pack layout's convention, `expressions/<expression>.png`. A manifest entry resolves only to a file that exists in
 * `files`, so a path outside the pack (`../`, absolute, a URL) or a missing file is dropped rather than fetched.
 *
 * @param id - The pack directory's name, used when the manifest is absent.
 * @param manifest - The manifest's text, or undefined when there is none.
 * @param files - Image URLs keyed by their path relative to the pack, e.g. `expressions/neutral.png`.
 * @returns The resolved pack.
 */
export function resolvePack(id: string, manifest: string | undefined, files: Readonly<Record<string, string>>): Pack {
  const parsed = manifest?.trim() ? Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(Manifest))(manifest)) : undefined

  if (parsed) {
    const images: Partial<Record<Expression, string>> = {}

    for (const [name, path] of Object.entries(parsed.expressions)) {
      const url = files[path]

      if (isExpression(name) && file.test(path) && url) images[name] = url
    }

    return {
      id: parsed.id,
      version: parsed.version,
      name: parsed.name,
      fallback: isExpression(parsed.fallback) ? parsed.fallback : "neutral",
      images,
    }
  }

  const images: Partial<Record<Expression, string>> = {}

  for (const [path, url] of Object.entries(files)) {
    const name = file.exec(path)?.[1]

    if (name && isExpression(name)) images[name] = url
  }

  return { id, version: "unversioned", name: undefined, fallback: "neutral", images }
}

/**
 * The bundled Kurisu pack. Vite resolves only files under `characters/kurisu/`, so the image set is fixed at build
 * time and inside the pack.
 *
 * @returns The resolved pack.
 */
export function bundledPack(): Pack {
  const base = "../../../../characters/kurisu/"

  const images = import.meta.glob<string>("../../../../characters/kurisu/expressions/*.{png,webp}", {
    eager: true,
    query: "?url",
    import: "default",
  })

  const manifests = import.meta.glob<string>("../../../../characters/kurisu/manifest.json", {
    eager: true,
    query: "?raw",
    import: "default",
  })

  const files = Object.fromEntries(Object.entries(images).map(([path, url]) => [path.slice(base.length), url]))

  return resolvePack("kurisu", manifests[`${base}manifest.json`], files)
}
