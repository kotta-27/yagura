// The sounds that say an agent is done: the app's own tones, made here rather than played from
// files, or one of the macOS alert sounds (played by the main process; see `sound:play`).

let ctx: AudioContext | null = null

/** The app's own tones, by the id kept in config.json's `chime`. The first is the default. */
export const TONES = [
  { id: 'bell', name: 'Bell' },
  { id: 'chime', name: 'Chime' },
  { id: 'pop', name: 'Drop' },
  { id: 'soft', name: 'Soft' },
] as const

/** A macOS sound is kept as `mac:<name>`. */
export const MAC = 'mac:'
/** Played instead of a chosen macOS sound when the work failed or was stopped. */
const MAC_FAILED = 'Basso'

/** One note: `at` seconds from now, at `hz`, fading out over `secs`; `to` bends the pitch down. */
function note(ac: AudioContext, at: number, hz: number, secs: number, peak: number, type: OscillatorType = 'sine', to?: number) {
  const start = ac.currentTime + at
  const osc = ac.createOscillator()
  const gain = ac.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(hz, start)
  if (to) osc.frequency.exponentialRampToValueAtTime(to, start + secs * 0.6)
  gain.gain.setValueAtTime(0, start)
  gain.gain.linearRampToValueAtTime(peak, start + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + secs)
  osc.connect(gain).connect(ac.destination)
  osc.start(start)
  osc.stop(start + secs + 0.05)
}

/** Each tone rises when work finished and falls, lower, when it failed or was stopped. */
const play: Record<string, (ac: AudioContext, ok: boolean) => void> = {
  bell(ac, ok) {
    if (ok) {
      note(ac, 0, 659.25, 0.5, 0.16)
      note(ac, 0.13, 987.77, 0.8, 0.16)
    } else {
      note(ac, 0, 392, 0.4, 0.18)
      note(ac, 0.16, 293.66, 0.7, 0.18)
    }
  },
  chime(ac, ok) {
    const hz = ok ? [1046.5, 1318.5, 1568] : [783.99, 659.25, 523.25]
    hz.forEach((h, i) => note(ac, i * 0.09, h, 0.9 - i * 0.1, 0.1, 'triangle'))
  },
  pop(ac, ok) {
    if (ok) note(ac, 0, 1200, 0.14, 0.22, 'sine', 700)
    else {
      note(ac, 0, 520, 0.12, 0.22, 'sine', 300)
      note(ac, 0.14, 420, 0.16, 0.22, 'sine', 240)
    }
  },
  soft(ac, ok) {
    const hz = ok ? [440, 554.37] : [220, 261.63]
    for (const h of hz) note(ac, 0, h, 1.4, 0.07)
  },
}

/** Says an agent is done, with the chosen sound (`chime` from config.json). */
export function playDone(ok: boolean, chime = 'bell') {
  if (chime.startsWith(MAC)) return window.yagura.playSound(ok ? chime.slice(MAC.length) : MAC_FAILED)
  try {
    ctx ??= new AudioContext()
    void ctx.resume()
    ;(play[chime] ?? play.bell)(ctx, ok)
  } catch {
    // No audio device: the marks in the window and the notification still tell.
  }
}
