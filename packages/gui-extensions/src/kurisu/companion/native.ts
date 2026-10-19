import { Option, Predicate, Schema } from "effect"
import type { PowerStatus } from "./system"

// Main-only native calls for the companion, through the prebuilt FFI library koffi (PROGRESS.md "Stack decision").
// Everything here is optional: when koffi or a system library is missing, the companion works without what it gives
// (no fullscreen hiding, no battery level) and everything else keeps working.

/** Native system facts. */
export interface Native {
  /** Whether a fullscreen app, D3D game or presentation has the foreground. Undefined when unknown. */
  fullscreen(): boolean | undefined
  /** The power status (mains, battery level). Undefined when unknown. */
  power(): PowerStatus | undefined
}

/** A `Native` that knows nothing, for other platforms or a failed load. */
export const unavailable: Native = { fullscreen: () => undefined, power: () => undefined }

// SHQueryUserNotificationState results that mean "do not show ambient UI now": QUNS_BUSY (a fullscreen app),
// QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_PRESENTATION_MODE. QUNS_NOT_PRESENT (locked, screen saver) also hides nothing
// visible, so it is not treated as fullscreen.
const fullscreen = (state: number) => state === 2 || state === 3 || state === 4

// The fields of the output object koffi fills for GetSystemPowerStatus, parsed rather than trusted.
const decodePower = Schema.decodeUnknownOption(
  Schema.Struct({ ACLineStatus: Schema.Number, BatteryFlag: Schema.Number, BatteryLifePercent: Schema.Number }),
)

/**
 * Loads the native helpers. The FFI library is imported by a computed name, so bundlers leave it to runtime resolution
 * and a missing install is a no-op instead of a build or start failure. Each helper fails on its own.
 *
 * @param platform - `process.platform`.
 * @param report - Receives why something failed to load.
 * @returns The helpers, or `unavailable`.
 */
export async function loadNative(platform: string, report: (message: string) => void): Promise<Native> {
  if (platform !== "win32") return unavailable

  const fail = (cause: unknown) => report(cause instanceof Error ? cause.message : String(cause))

  try {
    const name = "koffi"
    const module: unknown = await import(/* @vite-ignore */ name)
    const library = Predicate.hasProperty(module, "default") ? module.default : module

    if (!Predicate.hasProperty(library, "load") || !Predicate.isFunction(library.load)) {
      throw new Error("koffi has no load()")
    }

    const notificationState = (() => {
      try {
        const shell32: unknown = library.load("shell32.dll")

        if (!Predicate.hasProperty(shell32, "func") || !Predicate.isFunction(shell32.func)) {
          throw new Error("shell32 has no func()")
        }

        const query: unknown = shell32.func("long __stdcall SHQueryUserNotificationState(_Out_ int *pquns)")

        if (!Predicate.isFunction(query)) throw new Error("SHQueryUserNotificationState is unavailable")

        return query
      } catch (cause) {
        fail(cause)

        return undefined
      }
    })()

    const powerStatus = (() => {
      try {
        if (!Predicate.hasProperty(library, "struct") || !Predicate.isFunction(library.struct)) {
          throw new Error("koffi has no struct()")
        }

        library.struct("SYSTEM_POWER_STATUS", {
          ACLineStatus: "uint8",
          BatteryFlag: "uint8",
          BatteryLifePercent: "uint8",
          SystemStatusFlag: "uint8",
          BatteryLifeTime: "uint32",
          BatteryFullLifeTime: "uint32",
        })
        const kernel32: unknown = library.load("kernel32.dll")

        if (!Predicate.hasProperty(kernel32, "func") || !Predicate.isFunction(kernel32.func)) {
          throw new Error("kernel32 has no func()")
        }

        const query: unknown = kernel32.func("bool __stdcall GetSystemPowerStatus(_Out_ SYSTEM_POWER_STATUS *status)")

        if (!Predicate.isFunction(query)) throw new Error("GetSystemPowerStatus is unavailable")

        return query
      } catch (cause) {
        fail(cause)

        return undefined
      }
    })()

    return {
      fullscreen() {
        if (!notificationState) return undefined
        const out = [0]
        const result: unknown = notificationState(out)

        if (result !== 0) return undefined

        return fullscreen(out[0] ?? 0)
      },
      power() {
        if (!powerStatus) return undefined
        const out = {}

        if (powerStatus(out) !== true) return undefined

        return Option.getOrUndefined(decodePower(out))
      },
    }
  } catch (cause) {
    fail(cause)

    return unavailable
  }
}
