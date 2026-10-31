package com.personal.tunewell

import org.json.JSONObject
import kotlin.math.pow

/**
 * Speed, pitch, reverb and vocal removal (src/audio/soundFx.ts). Speed and pitch are the
 * player's own (ExoPlayer's playback parameters); reverb and vocal removal are done by
 * SoundFxProcessor, which reads `config` on the playback thread and glides to new values.
 */
class SoundConfig(
  /** Playback speed (1 = normal). */
  val speed: Float,
  /** Pitch as a frequency ratio (1 = unchanged; 2 = an octave up). */
  val pitch: Float,
  /** Reverb amount, 0..1. */
  val reverb: Float,
  /** How much of the centre (where vocals usually are) is removed, 0..1. */
  val vocals: Float,
) {
  companion object {
    val OFF = SoundConfig(1f, 1f, 0f, 0f)
  }
}

object SoundFx {
  @Volatile
  var config: SoundConfig = SoundConfig.OFF

  /** The UI's settings (JSON, as src/audio/soundFx.ts SoundFxState); bad values fall back to off. */
  fun parse(json: String): SoundConfig {
    val o = JSONObject(json)
    val speed = finite(o.optDouble("speed", 1.0), 1.0).coerceIn(0.5, 2.0)
    val semitones = finite(o.optDouble("pitchSemitones", 0.0), 0.0).coerceIn(-12.0, 12.0)
    // "Like a record": slower is also lower, faster also higher (slowed / nightcore).
    val withSpeed = o.optBoolean("pitchWithSpeed", false)
    val pitch = (if (withSpeed) speed else 1.0) * 2.0.pow(semitones / 12)
    return SoundConfig(
      speed = speed.toFloat(),
      pitch = pitch.coerceIn(0.25, 4.0).toFloat(),
      reverb = finite(o.optDouble("reverb", 0.0), 0.0).coerceIn(0.0, 1.0).toFloat(),
      vocals = finite(o.optDouble("vocalRemoval", 0.0), 0.0).coerceIn(0.0, 1.0).toFloat(),
    )
  }

  private fun finite(v: Double, fallback: Double) = if (v.isFinite()) v else fallback
}
