// The sounds that say an agent is done, made here rather than played from files.

let ctx: AudioContext | null = null

/** One soft bell-like note: `at` seconds from now, at `hz`. */
function note(ac: AudioContext, at: number, hz: number, secs: number, peak: number) {
  const start = ac.currentTime + at
  const osc = ac.createOscillator()
  const gain = ac.createGain()
  osc.type = 'sine'
  osc.frequency.value = hz
  gain.gain.setValueAtTime(0, start)
  gain.gain.linearRampToValueAtTime(peak, start + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + secs)
  osc.connect(gain).connect(ac.destination)
  osc.start(start)
  osc.stop(start + secs + 0.05)
}

/** Two rising notes for work that finished; two falling, lower ones for work that failed or was stopped. */
export function playDone(ok: boolean) {
  try {
    ctx ??= new AudioContext()
    void ctx.resume()
    if (ok) {
      note(ctx, 0, 659.25, 0.5, 0.16)
      note(ctx, 0.13, 987.77, 0.8, 0.16)
    } else {
      note(ctx, 0, 392, 0.4, 0.18)
      note(ctx, 0.16, 293.66, 0.7, 0.18)
    }
  } catch {
    // No audio device: the marks in the window and the notification still tell.
  }
}
