package com.personal.tunewell

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The audio processing, sample by sample: the same steps as src/audio/dspEngine.ts (the
 * reference), checked against the same test vectors (contracts/dsp_vectors.json).
 *
 * Signal order, in floating point:
 *   gain (loudness normalization + EQ preamp) -> EQ bands -> safety limiter -> output
 * Settings glide over RAMP_MS; bands fade in and out. Nothing is allocated while processing.
 */

class FxBand(
  val id: String,
  val type: String,
  val freq: Double,
  val gainDb: Double,
  val q: Double,
  val channel: String,
  val enabled: Boolean,
)

class FxConfig(
  val eqEnabled: Boolean,
  val preampDb: Double,
  val bands: List<FxBand>,
  val gainDb: Double,
  val limiter: Boolean,
  val ceilingDb: Double,
) {
  /** Nothing to do: the sound passes untouched (only delayed by the limiter's lookahead). */
  val isOff: Boolean get() = !eqEnabled && gainDb == 0.0 && !limiter

  companion object {
    val OFF = FxConfig(false, 0.0, emptyList(), 0.0, false, -1.0)
  }
}

/** One band's filter (see src/audio/eq.ts: a state-variable filter equal to the RBJ biquads). */
class Coefficients(val g: Double, val k: Double, val a1: Double, val a2: Double, val a3: Double, val m0: Double, val m1: Double, val m2: Double)

object EqMath {
  const val MIN_FREQ = 10.0
  const val MIN_Q = 0.1
  const val MAX_Q = 30.0
  private const val MAX_FREQ_RATIO = 0.45

  fun coefficients(type: String, freq: Double, gainDb: Double, q: Double, sampleRate: Int): Coefficients {
    val f = freq.coerceIn(MIN_FREQ, sampleRate * MAX_FREQ_RATIO)
    val qq = q.coerceIn(MIN_Q, MAX_Q)
    val a = 10.0.pow(gainDb / 40)
    var g = tan(PI * f / sampleRate)
    var k = 1 / qq
    var m0 = 1.0
    var m1 = 0.0
    var m2 = 0.0
    when (type) {
      "lowpass" -> { m0 = 0.0; m1 = 0.0; m2 = 1.0 }
      "highpass" -> { m0 = 1.0; m1 = -k; m2 = -1.0 }
      "notch" -> { m0 = 1.0; m1 = -k; m2 = 0.0 }
      "peaking" -> { k = 1 / (qq * a); m0 = 1.0; m1 = k * (a * a - 1); m2 = 0.0 }
      "lowshelf" -> { g /= sqrt(a); m0 = 1.0; m1 = k * (a - 1); m2 = a * a - 1 }
      "highshelf" -> { g *= sqrt(a); m0 = a * a; m1 = k * (1 - a) * a; m2 = 1 - a * a }
    }
    val a1 = 1 / (1 + g * (g + k))
    val a2 = g * a1
    val a3 = g * a2
    return Coefficients(g, k, a1, a2, a3, m0, m1, m2)
  }
}

class EqEngine(val sampleRate: Int, val channels: Int) {
  companion object {
    const val RAMP_MS = 30
    const val SUB_BLOCK = 32
    const val LOOKAHEAD_MS = 5
    const val RELEASE_MS = 150
    const val MAX_BANDS = 20
    private const val SLOTS = MAX_BANDS * 2
  }

  private class Slot(channels: Int) {
    var id: String? = null
    var type = "peaking"
    var channel = "both"
    var logF = 0.0; var gainDb = 0.0; var q = 1.0
    var tLogF = 0.0; var tGainDb = 0.0; var tQ = 1.0
    var dLogF = 0.0; var dGainDb = 0.0; var dQ = 0.0
    var blocksLeft = 0
    var pType: String? = null
    var pChannel: String? = null
    var removing = false
    var mix = 0.0; var mixTarget = 0.0; var mixStep = 0.0; var mixLeft = 0
    var want = 0.0
    var a1 = 0.0; var a2 = 0.0; var a3 = 0.0; var m0 = 1.0; var m1 = 0.0; var m2 = 0.0
    val state = DoubleArray(channels * 2)
  }

  private val rampSamples = max(1, (RAMP_MS * sampleRate / 1000.0).roundToInt())
  private val rampBlocks = max(1, ceil(rampSamples.toDouble() / SUB_BLOCK).toInt())
  private val slots = Array(SLOTS) { Slot(channels) }
  private val frame = DoubleArray(channels)

  private var eqEnabled = false
  private var gain = 1.0
  private var gainTarget = 1.0
  private var gainStep = 0.0
  private var gainLeft = 0

  private val window = max(1, (LOOKAHEAD_MS * sampleRate / 1000.0).roundToInt())
  private val delayFrames = window - 1
  val latencyFrames: Int get() = delayFrames
  private val release = 1 - exp(-1 / ((RELEASE_MS / 1000.0) * sampleRate))
  private var limiterOn = false
  private var ceiling = 1.0
  private var r = 1.0
  private val dqVal = DoubleArray(window + 1)
  private val dqAt = LongArray(window + 1)
  private var dqFront = 0
  private var dqCount = 0
  private val box = DoubleArray(window)
  private var boxSum = window.toDouble()
  private var boxAt = 0
  private val delay = FloatArray(max(1, delayFrames) * channels)
  private var delayAt = 0
  private var t = 0L

  init {
    reset()
  }

  private fun dbToGain(db: Double) = 10.0.pow(db / 20)

  private fun computeCoefficients(s: Slot) {
    val c = EqMath.coefficients(s.type, exp(s.logF), s.gainDb, s.q, sampleRate)
    s.a1 = c.a1; s.a2 = c.a2; s.a3 = c.a3; s.m0 = c.m0; s.m1 = c.m1; s.m2 = c.m2
  }

  private fun fadeTo(s: Slot, target: Double, snap: Boolean) {
    if (snap) {
      s.mix = target; s.mixTarget = target; s.mixLeft = 0
      return
    }
    if (s.mix == target && s.mixLeft == 0) return
    if (s.mix == 0.0 && target > 0) s.state.fill(0.0)
    s.mixTarget = target
    s.mixStep = (target - s.mix) / rampSamples
    s.mixLeft = rampSamples
  }

  private fun settle(s: Slot) {
    s.logF = s.tLogF; s.gainDb = s.tGainDb; s.q = s.tQ
    s.blocksLeft = 0
    computeCoefficients(s)
  }

  private fun afterFadeOut(s: Slot, snap: Boolean) {
    if (s.removing) {
      s.id = null
      s.removing = false
      return
    }
    if (s.pType != null || s.pChannel != null) {
      s.pType?.let { s.type = it }
      s.pChannel?.let { s.channel = it }
      s.pType = null; s.pChannel = null
      settle(s)
      s.state.fill(0.0)
      fadeTo(s, s.want, snap)
    }
  }

  /** New settings; `snap` applies them at once (nothing is playing yet). */
  fun setConfig(config: FxConfig, snap: Boolean = false) {
    eqEnabled = config.eqEnabled
    val bands = config.bands.take(MAX_BANDS)
    for (s in slots) {
      if (s.id == null) continue
      if (bands.none { it.id == s.id }) {
        s.removing = true
        s.want = 0.0
        fadeTo(s, 0.0, snap)
      }
    }
    for (b in bands) {
      val want = if (eqEnabled && b.enabled) 1.0 else 0.0
      val tLogF = ln(max(1.0, b.freq))
      var s = slots.firstOrNull { it.id == b.id && !it.removing }
      if (s == null) {
        s = slots.firstOrNull { it.id == null } ?: continue
        s.id = b.id
        s.type = b.type
        s.channel = b.channel
        s.pType = null; s.pChannel = null
        s.tLogF = tLogF; s.tGainDb = b.gainDb; s.tQ = b.q
        settle(s)
        s.state.fill(0.0)
        s.mix = 0.0; s.mixTarget = 0.0; s.mixLeft = 0
        s.want = want
        fadeTo(s, want, snap)
        continue
      }
      s.want = want
      val changed = s.tLogF != tLogF || s.tGainDb != b.gainDb || s.tQ != b.q
      s.tLogF = tLogF; s.tGainDb = b.gainDb; s.tQ = b.q
      if (b.type != s.type || b.channel != s.channel) {
        s.pType = b.type
        s.pChannel = b.channel
        fadeTo(s, 0.0, snap)
      } else {
        s.pType = null; s.pChannel = null
        if (changed) {
          if (snap || s.mix == 0.0) settle(s)
          else {
            s.dLogF = (s.tLogF - s.logF) / rampBlocks
            s.dGainDb = (s.tGainDb - s.gainDb) / rampBlocks
            s.dQ = (s.tQ - s.q) / rampBlocks
            s.blocksLeft = rampBlocks
          }
        }
        fadeTo(s, want, snap)
      }
    }
    if (snap) for (s in slots) if (s.id != null && s.mix == 0.0) afterFadeOut(s, true)

    val target = dbToGain((if (eqEnabled) config.preampDb else 0.0) + config.gainDb)
    if (snap) {
      gain = target; gainTarget = target; gainLeft = 0
    } else if (target != gainTarget) {
      gainTarget = target
      gainStep = (target - gain) / rampSamples
      gainLeft = rampSamples
    }
    limiterOn = config.limiter
    ceiling = dbToGain(min(0.0, config.ceilingDb))
  }

  /** Forgets the sound so far (a seek or a new song) and applies the settings at once. */
  fun reset() {
    for (s in slots) s.state.fill(0.0)
    r = 1.0
    dqFront = 0; dqCount = 0
    box.fill(1.0)
    boxSum = window.toDouble()
    boxAt = 0
    delay.fill(0f)
    delayAt = 0
    gain = gainTarget
    gainLeft = 0
    for (s in slots) {
      if (s.id == null) continue
      if (s.blocksLeft > 0) settle(s)
      s.mix = s.mixTarget
      s.mixLeft = 0
      if (s.mix == 0.0) afterFadeOut(s, true)
    }
  }

  /** Processes `frames` interleaved frames of `buf` in place, starting at `offset`. */
  fun process(buf: FloatArray, frames: Int, offset: Int = 0) {
    var start = 0
    while (start < frames) {
      val n = min(SUB_BLOCK, frames - start)
      for (s in slots) {
        if (s.id == null) continue
        if (s.blocksLeft > 0) {
          s.logF += s.dLogF; s.gainDb += s.dGainDb; s.q += s.dQ
          if (--s.blocksLeft == 0) {
            s.logF = s.tLogF; s.gainDb = s.tGainDb; s.q = s.tQ
          }
          computeCoefficients(s)
        }
        if (s.mix == 0.0 && s.mixLeft == 0) afterFadeOut(s, false)
      }
      for (i in 0 until n) {
        val base = offset + (start + i) * channels
        if (gainLeft > 0) {
          gain += gainStep
          if (--gainLeft == 0) gain = gainTarget
        }
        for (ch in 0 until channels) frame[ch] = buf[base + ch] * gain

        for (s in slots) {
          if (s.id == null) continue
          if (s.mixLeft > 0) {
            s.mix += s.mixStep
            if (--s.mixLeft == 0) s.mix = s.mixTarget
          }
          val mix = s.mix
          if (mix == 0.0) continue
          val left = s.channel == "left"
          val right = s.channel == "right"
          for (ch in 0 until channels) {
            if (if (left) ch != 0 else if (right) ch != 1 else false) continue
            val v0 = frame[ch]
            val st = s.state
            val ic1 = st[ch * 2]
            val ic2 = st[ch * 2 + 1]
            val v3 = v0 - ic2
            val v1 = s.a1 * ic1 + s.a2 * v3
            val v2 = ic2 + s.a2 * ic1 + s.a3 * v3
            st[ch * 2] = 2 * v1 - ic1
            st[ch * 2 + 1] = 2 * v2 - ic2
            val y = s.m0 * v0 + s.m1 * v1 + s.m2 * v2
            frame[ch] = if (mix == 1.0) y else v0 + mix * (y - v0)
          }
        }

        var peak = 0.0
        for (ch in 0 until channels) peak = max(peak, abs(frame[ch]))
        val need = if (limiterOn && peak > ceiling) ceiling / peak else 1.0
        r = if (need < r) need else r + (need - r) * release
        while (dqCount > 0 && dqVal[(dqFront + dqCount - 1) % dqVal.size] >= r) dqCount--
        val back = (dqFront + dqCount) % dqVal.size
        dqVal[back] = r
        dqAt[back] = t
        dqCount++
        while (dqAt[dqFront] <= t - window) {
          dqFront = (dqFront + 1) % dqVal.size
          dqCount--
        }
        val hold = dqVal[dqFront]
        boxSum += hold - box[boxAt]
        box[boxAt] = hold
        boxAt = (boxAt + 1) % window
        val g = boxSum / window
        t++

        val lim = if (limiterOn) ceiling else 1.0
        for (ch in 0 until channels) {
          val out: Double
          if (delayFrames > 0) {
            val at = delayAt * channels + ch
            out = delay[at].toDouble()
            delay[at] = frame[ch].toFloat()
          } else out = frame[ch]
          val v = if (g == 1.0) out else out * g
          buf[base + ch] = (if (v > lim) lim else if (v < -lim) -lim else v).toFloat()
        }
        if (delayFrames > 0) delayAt = (delayAt + 1) % delayFrames
      }
      start += SUB_BLOCK
    }
  }
}
