package com.personal.tunewell

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.roundToInt

/**
 * Vocal removal and reverb (SoundFx), inside ExoPlayer's audio output before the equalizer
 * (EqProcessor), so the equalizer's limiter also catches the reverb's peaks. Speed and pitch
 * are done after it, by the player.
 *
 * Vocal removal: vocals are usually mixed in the centre, the same in both channels. Removing
 * the centre (mid) leaves the sides; the centre's bass is kept, so the bass and kick drum stay.
 * Reverb: Freeverb (Schroeder-Moorer: eight damped combs and four allpasses per channel).
 * Settings glide (about 50 ms), and with both off the samples pass unchanged.
 */
@OptIn(UnstableApi::class)
class SoundFxProcessor : BaseAudioProcessor() {
  private var engine: SoundFxEngine? = null
  private var samples = FloatArray(0)

  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    val encoding = inputAudioFormat.encoding
    if (encoding != C.ENCODING_PCM_16BIT && encoding != C.ENCODING_PCM_FLOAT) {
      throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
    }
    return inputAudioFormat
  }

  override fun queueInput(inputBuffer: ByteBuffer) {
    val bytes = inputBuffer.remaining()
    if (bytes == 0) return
    val format = inputAudioFormat
    val e = engine ?: SoundFxEngine(format.sampleRate, format.channelCount).also { engine = it }
    val config = SoundFx.config
    val float = format.encoding == C.ENCODING_PCM_FLOAT
    if (e.idle(config)) {
      // Nothing on: pass the bytes through as they are.
      val out = replaceOutputBuffer(bytes)
      out.put(inputBuffer)
      out.flip()
      return
    }
    val frames = bytes / format.bytesPerFrame
    val count = frames * format.channelCount
    if (samples.size < count) samples = FloatArray(count)
    for (i in 0 until count) {
      samples[i] = if (float) inputBuffer.getFloat() else inputBuffer.getShort() / 32768f
    }
    inputBuffer.position(inputBuffer.limit())
    e.process(samples, frames, config)
    val out = replaceOutputBuffer(count * (if (float) 4 else 2))
    for (i in 0 until count) {
      if (float) out.putFloat(samples[i])
      else out.putShort((samples[i] * 32768f).roundToInt().coerceIn(-32768, 32767).toShort())
    }
    out.flip()
  }


  /** A seek or a new song: the reverb's tail belongs to the sound before it. */
  override fun onFlush() {
    val format = inputAudioFormat
    val e = engine
    engine = if (e != null && e.sampleRate == format.sampleRate && e.channels == format.channelCount) {
      e.also { it.reset(SoundFx.config) }
    } else if (format.sampleRate > 0 && format.channelCount > 0) {
      SoundFxEngine(format.sampleRate, format.channelCount).also { it.reset(SoundFx.config) }
    } else {
      null
    }
  }

  override fun onReset() {
    engine = null
    samples = FloatArray(0)
  }
}

/** The processing itself, on interleaved float samples. Nothing is allocated while processing. */
class SoundFxEngine(val sampleRate: Int, val channels: Int) {
  private companion object {
    // Freeverb's tunings (in samples at 44.1 kHz), and the right channel's offset.
    val COMBS = intArrayOf(1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617)
    val ALLPASSES = intArrayOf(556, 441, 341, 225)
    const val SPREAD = 23
    const val INPUT_GAIN = 0.015f
    const val DAMP = 0.4f
    const val GLIDE_MS = 50.0
    /** Below this, the centre is kept (bass and kick drum). */
    const val KEEP_BASS_HZ = 160.0
  }

  private class Comb(size: Int) {
    val buf = FloatArray(size)
    var idx = 0
    var store = 0f
    fun process(input: Float, feedback: Float, damp: Float): Float {
      val out = buf[idx]
      store = out * (1 - damp) + store * damp
      buf[idx] = input + store * feedback
      if (++idx == buf.size) idx = 0
      return out
    }
    fun clear() { buf.fill(0f); idx = 0; store = 0f }
  }

  private class Allpass(size: Int) {
    val buf = FloatArray(size)
    var idx = 0
    fun process(input: Float): Float {
      val bufOut = buf[idx]
      buf[idx] = input + bufOut * 0.5f
      if (++idx == buf.size) idx = 0
      return bufOut - input
    }
    fun clear() { buf.fill(0f); idx = 0 }
  }

  private val scale = sampleRate / 44100.0
  private fun scaled(n: Int) = maxOf(1, (n * scale).roundToInt())
  private val combs = Array(2) { ch -> Array(COMBS.size) { Comb(scaled(COMBS[it] + ch * SPREAD)) } }
  private val allpasses = Array(2) { ch -> Array(ALLPASSES.size) { Allpass(scaled(ALLPASSES[it] + ch * SPREAD)) } }

  private val glide = (1 - exp(-1000.0 / (GLIDE_MS * sampleRate))).toFloat()
  private val bassCoef = (1 - exp(-2 * PI * KEEP_BASS_HZ / sampleRate)).toFloat()

  // Current (gliding) amounts.
  private var vocals = 0f
  private var wet = 0f
  private var dry = 1f
  private var feedback = 0.8f
  // The centre's bass (two one-pole lowpasses in a row).
  private var bass1 = 0f
  private var bass2 = 0f

  /** Nothing to do: both effects off, and faded out. */
  fun idle(config: SoundConfig): Boolean =
    config.reverb == 0f && config.vocals == 0f && vocals < 1e-4f && wet < 1e-4f

  fun reset(config: SoundConfig) {
    combs.forEach { ch -> ch.forEach { it.clear() } }
    allpasses.forEach { ch -> ch.forEach { it.clear() } }
    bass1 = 0f; bass2 = 0f
    vocals = config.vocals
    wet = wetFor(config.reverb); dry = dryFor(config.reverb); feedback = feedbackFor(config.reverb)
  }

  // Tuned so the level stays within about 1 dB of the original at any amount.
  private fun wetFor(a: Float) = a * 0.8f
  private fun dryFor(a: Float) = 1f - 0.4f * a
  private fun feedbackFor(a: Float) = 0.78f + 0.14f * a

  fun process(samples: FloatArray, frames: Int, config: SoundConfig) {
    val tWet = wetFor(config.reverb)
    val tDry = dryFor(config.reverb)
    val tFeedback = feedbackFor(config.reverb)
    val tVocals = config.vocals
    val stereo = channels >= 2
    for (f in 0 until frames) {
      vocals += (tVocals - vocals) * glide
      wet += (tWet - wet) * glide
      dry += (tDry - dry) * glide
      feedback += (tFeedback - feedback) * glide
      val i = f * channels
      var l = samples[i]
      var r = if (stereo) samples[i + 1] else l

      if (stereo && vocals > 0f) {
        val mid = (l + r) * 0.5f
        val side = (l - r) * 0.5f
        bass1 += (mid - bass1) * bassCoef
        bass2 += (bass1 - bass2) * bassCoef
        val keptMid = mid - vocals * (mid - bass2)
        l = keptMid + side
        r = keptMid - side
      }

      if (wet > 1e-4f) {
        val input = (l + r) * INPUT_GAIN
        var outL = 0f
        var outR = 0f
        for (c in combs[0]) outL += c.process(input, feedback, DAMP)
        for (c in combs[1]) outR += c.process(input, feedback, DAMP)
        for (a in allpasses[0]) outL = a.process(outL)
        for (a in allpasses[1]) outR = a.process(outR)
        l = l * dry + outL * wet
        r = r * dry + outR * wet
      }

      // The reverb can add a little to the loudest peaks: keep them in range.
      samples[i] = (if (stereo) l else (l + r) * 0.5f).coerceIn(-1f, 1f)
      if (stereo) samples[i + 1] = r.coerceIn(-1f, 1f)
    }
  }
}
