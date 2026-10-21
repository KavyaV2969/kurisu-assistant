import { expect, test } from "bun:test"
import { parse, type Parsed } from "./commands"

const commands: [string, Parsed][] = [
  ["/chat", { kind: "command", name: "chat", argument: "" }],
  ["  /agent  ", { kind: "command", name: "agent", argument: "" }],
  ["/presentation vn", { kind: "command", name: "presentation", argument: "vn" }],
  ["/presentation   silent  ", { kind: "command", name: "presentation", argument: "silent" }],
  ["/help", { kind: "command", name: "help", argument: "" }],
  ["/model", { kind: "pending", name: "model" }],
  ["/character", { kind: "pending", name: "character" }],
  ["/frobnicate", { kind: "unknown", name: "frobnicate" }],
]

test.each(commands)("%p is a KURISU command", (input, expected) => {
  expect(parse(input)).toEqual(expected)
})

test.each([
  ["plain text", "explain this error"],
  ["a path", "/usr/bin/env is missing"],
  ["a slash word that is not first", "please run /chat"],
  ["pasted multi-line text", "/chat\nrm -rf build"],
  ["a URL", "/https://example.com"],
  ["an uppercase word", "/Chat"],
])("%s stays text", (_, input) => {
  expect(parse(input).kind).toBe("text")
})
