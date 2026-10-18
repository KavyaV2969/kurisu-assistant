import { Schema } from "effect"
import { Ipc } from "../sdk"

/**
 * Typed bridge between the KURISU window entry and its single main-side coordinator. Narrow operations only: the
 * renderer never gets arbitrary Electron execution or filesystem access.
 */
export const Kurisu = Ipc.define({
  id: "kurisu",
  methods: {
    /** The coordinator's current operating mode. */
    mode: { output: Schema.Literals(["chat", "agent"]) },
    /** Selects Conversation or Agent mode for future input. */
    setMode: { input: Schema.Literals(["chat", "agent"]) },
  },
})
