package com.personal.tunewell

import org.json.JSONObject

/**
 * The effects settings the player's audio processor (EqProcessor) follows. Set by the UI
 * (PlayerPlugin "fx", from src/audio/audioFx.ts); read on the playback thread, which picks up
 * a new value at its next buffer and glides to it.
 */
object AudioFx {
  @Volatile
  var config: FxConfig = FxConfig.OFF

  /** The UI's settings (JSON, as src/audio/dspEngine.ts FxConfig); bad values fall back to off. */
  fun parse(json: String): FxConfig {
    val o = JSONObject(json)
    val bands = o.optJSONArray("bands")
    val list = ArrayList<FxBand>()
    if (bands != null) {
      for (i in 0 until minOf(bands.length(), EqEngine.MAX_BANDS)) {
        val b = bands.getJSONObject(i)
        val type = b.getString("type")
        val channel = b.optString("channel", "both")
        if (type !in TYPES || channel !in CHANNELS) continue
        list.add(
          FxBand(
            id = b.getString("id"),
            type = type,
            freq = finite(b.getDouble("freq"), 1000.0),
            gainDb = finite(b.optDouble("gainDb", 0.0), 0.0).coerceIn(-24.0, 24.0),
            q = finite(b.optDouble("q", 1.0), 1.0),
            channel = channel,
            enabled = b.optBoolean("enabled", true),
          )
        )
      }
    }
    return FxConfig(
      eqEnabled = o.optBoolean("eqEnabled", false),
      preampDb = finite(o.optDouble("preampDb", 0.0), 0.0).coerceIn(-30.0, 12.0),
      bands = list,
      gainDb = finite(o.optDouble("gainDb", 0.0), 0.0).coerceIn(-30.0, 15.0),
      limiter = o.optBoolean("limiter", false),
      ceilingDb = finite(o.optDouble("ceilingDb", -1.0), -1.0).coerceIn(-12.0, 0.0),
    )
  }

  private val TYPES = setOf("peaking", "lowshelf", "highshelf", "lowpass", "highpass", "notch")
  private val CHANNELS = setOf("both", "left", "right")

  private fun finite(v: Double, fallback: Double) = if (v.isFinite()) v else fallback
}
