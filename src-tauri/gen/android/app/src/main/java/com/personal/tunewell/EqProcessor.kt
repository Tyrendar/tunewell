package com.personal.tunewell

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.roundToInt

/**
 * The player's equalizer, loudness gain and limiter (EqEngine) inside ExoPlayer's audio
 * output: every song the app plays passes through it, on every output (speaker, wired,
 * Bluetooth). It only changes this app's sound; the phone's own effects may still apply after.
 *
 * 16-bit and float audio come out in the same format they came in. With nothing switched on,
 * the samples pass unchanged (delayed by the limiter's 5 ms lookahead).
 */
@OptIn(UnstableApi::class)
class EqProcessor : BaseAudioProcessor() {
  private var engine: EqEngine? = null
  private var applied: FxConfig? = null
  private var samples = FloatArray(0)
  /** The lookahead's last samples were let out for this stream (end of stream can be signalled repeatedly). */
  private var tailDone = false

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
    val e = engine ?: EqEngine(format.sampleRate, format.channelCount).also {
      engine = it
      applied = null
    }
    val config = AudioFx.config
    if (config !== applied) {
      e.setConfig(config, snap = applied == null)
      applied = config
    }
    val frames = bytes / format.bytesPerFrame
    val count = frames * format.channelCount
    if (samples.size < count) samples = FloatArray(count)
    val float = format.encoding == C.ENCODING_PCM_FLOAT
    for (i in 0 until count) {
      samples[i] = if (float) inputBuffer.getFloat() else inputBuffer.getShort() / 32768f
    }
    inputBuffer.position(inputBuffer.limit())
    e.process(samples, frames)
    val out = replaceOutputBuffer(count * (if (float) 4 else 2))
    for (i in 0 until count) {
      if (float) out.putFloat(samples[i])
      else out.putShort((samples[i] * 32768f).roundToInt().coerceIn(-32768, 32767).toShort())
    }
    out.flip()
  }

  /** A seek or a new song: the sound so far is gone; settings apply at once. */
  override fun onFlush() {
    tailDone = false
    val format = inputAudioFormat
    val e = engine
    if (e == null || e.sampleRate != format.sampleRate || e.channels != format.channelCount) {
      engine = if (format.sampleRate > 0 && format.channelCount > 0) EqEngine(format.sampleRate, format.channelCount) else null
    } else {
      e.reset()
    }
    val config = AudioFx.config
    engine?.setConfig(config, snap = true)
    applied = config
  }

  /**
   * The song ended, or the player drains the effects to change speed: let out what the
   * lookahead still holds, once. After another processor, end of stream is signalled on
   * every pass until this one has ended, so a second tail would keep it from ever ending.
   */
  override fun onQueueEndOfStream() {
    if (tailDone) return
    tailDone = true
    val e = engine ?: return
    if (hasPendingOutput()) return // not taken yet: the last 5 ms are dropped, as before a seek
    val format = inputAudioFormat
    val frames = e.latencyFrames
    if (frames == 0) return
    val count = frames * format.channelCount
    if (samples.size < count) samples = FloatArray(count)
    samples.fill(0f, 0, count)
    e.process(samples, frames)
    val float = format.encoding == C.ENCODING_PCM_FLOAT
    val out = replaceOutputBuffer(count * (if (float) 4 else 2))
    for (i in 0 until count) {
      if (float) out.putFloat(samples[i])
      else out.putShort((samples[i] * 32768f).roundToInt().coerceIn(-32768, 32767).toShort())
    }
    out.flip()
  }

  override fun onReset() {
    tailDone = false
    engine = null
    applied = null
    samples = FloatArray(0)
  }
}
