/** Visual Novel sound for one window: reveal-linked blips and a short cue for instant text, synthesised with Web Audio. */
export interface Blips {
  /** One blip for a revealed character. Rate-limited, so a fast reveal does not stack sounds. */
  tick(): void
  /** A short cue for text shown at once. */
  cue(): void
  /** Silences anything still sounding. */
  stop(): void
  /** Stops and releases the audio context. The window's extension instance calls it when it ends. */
  dispose(): void
  /**
   * Runs `listener` on every blip beat the reveal produces, muted or not, so a visual can move with the sound.
   *
   * @param listener - Runs once per beat that passes the rate limit.
   * @returns Removes the listener.
   */
  onBeat(listener: () => void): () => void
}

/** The settings a blip reads when it plays, so a change applies to the next sound without rebuilding anything. */
export interface BlipSettings {
  /** No sound at all. */
  readonly muted: boolean
  /** Linear gain, 0–1. */
  readonly volume: number
}

// The shortest gap between reveal blips; typewriter steps are faster, so most characters stay silent.
const interval = 55

/**
 * Creates the window's blip player. The audio context opens on the first sound, so a window that never plays any
 * costs nothing, and a failure to open it (no audio device) leaves the player silent instead of throwing.
 *
 * @param settings - Read on every sound.
 * @returns The player.
 */
export function createBlips(settings: () => BlipSettings): Blips {
  let context: AudioContext | undefined
  let unavailable = false
  let last = 0
  const sounding = new Set<OscillatorNode>()
  const beats = new Set<() => void>()

  const open = () => {
    if (context || unavailable) return context

    try {
      context = new AudioContext()
    } catch {
      unavailable = true
    }

    return context
  }

  // One short tone. The pitch varies a little around `base` so a line does not sound like a metronome.
  const play = (base: number, duration: number, level: number) => {
    const current = settings()

    if (current.muted || current.volume <= 0) return
    const audio = open()

    if (!audio) return

    if (audio.state === "suspended") void audio.resume()
    const start = audio.currentTime
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()

    oscillator.type = "triangle"
    oscillator.frequency.value = base * (0.94 + Math.random() * 0.12)
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(level * current.volume, start + 0.005)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
    oscillator.connect(gain).connect(audio.destination)
    sounding.add(oscillator)
    oscillator.addEventListener("ended", () => {
      sounding.delete(oscillator)
      gain.disconnect()
    })
    oscillator.start(start)
    oscillator.stop(start + duration + 0.01)
  }

  const stop = () => {
    for (const oscillator of sounding) {
      try {
        oscillator.stop()
      } catch {
        // Already stopped; `ended` removes it.
      }
    }
  }

  return {
    tick() {
      const now = performance.now()

      if (now - last < interval) return
      last = now
      play(520, 0.045, 0.18)
      beats.forEach((listener) => listener())
    },
    cue() {
      play(660, 0.09, 0.22)
    },
    stop,
    dispose() {
      stop()
      beats.clear()
      void context?.close()
      context = undefined
    },
    onBeat(listener) {
      beats.add(listener)

      return () => beats.delete(listener)
    },
  }
}
