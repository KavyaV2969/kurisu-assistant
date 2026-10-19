import { Predicate } from "effect"

// Main-only native calls for the companion, through the prebuilt FFI library koffi (PROGRESS.md "Stack decision").
// Everything here is optional: when koffi or a system library is missing, the companion works without what it gives
// (for fullscreen detection: the character simply never hides for fullscreen apps).

/** Native system facts. */
export interface Native {
  /**
   * Whether a fullscreen app, D3D game or presentation has the foreground. Undefined when unknown.
   */
  fullscreen(): boolean | undefined
}

/** A `Native` that knows nothing, for other platforms or a failed load. */
export const unavailable: Native = { fullscreen: () => undefined }

// SHQueryUserNotificationState results that mean "do not show ambient UI now": QUNS_BUSY (a fullscreen app),
// QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_PRESENTATION_MODE. QUNS_NOT_PRESENT (locked, screen saver) also hides nothing
// visible, so it is not treated as fullscreen.
const fullscreen = (state: number) => state === 2 || state === 3 || state === 4

/**
 * Loads the native helpers. The FFI library is imported by a computed name, so bundlers leave it to runtime resolution
 * and a missing install is a no-op instead of a build or start failure.
 *
 * @param platform - `process.platform`.
 * @param report - Receives why loading failed.
 * @returns The helpers, or `unavailable`.
 */
export async function loadNative(platform: string, report: (message: string) => void): Promise<Native> {
  if (platform !== "win32") return unavailable

  try {
    const name = "koffi"
    const module: unknown = await import(/* @vite-ignore */ name)
    const library = Predicate.hasProperty(module, "default") ? module.default : module

    if (!Predicate.hasProperty(library, "load") || !Predicate.isFunction(library.load)) {
      throw new Error("koffi has no load()")
    }

    const shell32: unknown = library.load("shell32.dll")

    if (!Predicate.hasProperty(shell32, "func") || !Predicate.isFunction(shell32.func)) {
      throw new Error("shell32 has no func()")
    }

    const query: unknown = shell32.func("long __stdcall SHQueryUserNotificationState(_Out_ int *pquns)")

    if (!Predicate.isFunction(query)) throw new Error("SHQueryUserNotificationState is not callable")

    return {
      fullscreen() {
        const out = [0]
        const result: unknown = query(out)

        if (result !== 0) return undefined

        return fullscreen(out[0] ?? 0)
      },
    }
  } catch (cause) {
    report(cause instanceof Error ? cause.message : String(cause))

    return unavailable
  }
}
