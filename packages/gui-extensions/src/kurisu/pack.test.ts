import { expect, test } from "bun:test"
import { resolvePack } from "./pack"

const files = {
  "expressions/neutral.png": "/assets/neutral.png",
  "expressions/smug.png": "/assets/smug.png",
  "expressions/notes.png": "/assets/notes.png",
}

type Fields = { schema?: number; name?: string; fallback?: string; expressions?: Readonly<Record<string, string>> }

const manifest = (fields: Fields) =>
  JSON.stringify({ schema: 1, id: "kurisu", version: "1.0.0", fallback: "neutral", expressions: {}, ...fields })

test("a manifest maps expressions to images that exist inside the pack", () => {
  const pack = resolvePack(
    "dir",
    manifest({ name: "Kurisu", expressions: { neutral: "expressions/neutral.png", smug: "expressions/smug.png" } }),
    files,
  )

  expect(pack).toEqual({
    id: "kurisu",
    version: "1.0.0",
    name: "Kurisu",
    fallback: "neutral",
    images: { neutral: "/assets/neutral.png", smug: "/assets/smug.png" },
  })
})

test.each([
  ["a parent-directory path", "../secrets/neutral.png"],
  ["an absolute path", "C:/Users/someone/neutral.png"],
  ["a remote URL", "https://example.com/neutral.png"],
  ["a file the pack does not contain", "expressions/happy.png"],
  ["a nested path", "expressions/sub/neutral.png"],
])("a manifest entry with %s is dropped, not fetched", (_, path) => {
  const pack = resolvePack("dir", manifest({ expressions: { neutral: path } }), files)

  expect(pack.images).toEqual({})
})

test("expression names the view does not know are ignored", () => {
  const pack = resolvePack("dir", manifest({ expressions: { notes: "expressions/notes.png" } }), files)

  expect(pack.images).toEqual({})
})

test("an unknown fallback becomes neutral", () => {
  expect(resolvePack("dir", manifest({ fallback: "ecstatic" }), files).fallback).toBe("neutral")
})

test.each([
  ["no manifest", undefined],
  ["an empty manifest", ""],
  ["malformed JSON", "{"],
  ["an unsupported schema version", manifest({ schema: 2 })],
])("with %s, images follow the pack's file naming", (_, text) => {
  expect(resolvePack("dir", text, files)).toEqual({
    id: "dir",
    version: "unversioned",
    name: undefined,
    fallback: "neutral",
    images: { neutral: "/assets/neutral.png", smug: "/assets/smug.png" },
  })
})
