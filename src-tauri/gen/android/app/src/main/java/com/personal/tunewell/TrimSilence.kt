package com.personal.tunewell

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessorChain
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.DefaultAudioSink
import java.nio.ByteBuffer
import kotlin.math.abs

/**
 * "Trim silence" (Settings > Playback, Android): the silence at a song's start is left out,
 * and the silence at its end is reported, so the app moves on instead of playing it.
 * Silence inside a song (a pause, a quiet passage) is never touched.
 */
object TrimSilence {
  @Volatile
  var enabled = false

  /** Bumped for each song loaded from its start: only then is its leading silence trimmed. */
  @Volatile
  var songsFromStart = 0

  /** How long the sound reaching the output has been silent (ms), read with the position ticks. */
  @Volatile
  var silentMs = 0L

  /** Quieter than this (about -50 dBFS) counts as silence: a recording's noise floor, not music. */
  const val THRESHOLD = 0.003f
  /** At most this much is trimmed from a song's start. */
  const val MAX_LEADING_MS = 10_000L
}

/**
 * Leaves out the silence at a song's start (TrimSilence), and measures silence as the sound
 * goes by. Comes first in the chain, before the sound effects and the equalizer, so it sees
 * the song as it is. What it leaves out is counted (`skippedFrames`) so the player's position
 * still says where in the song it is.
 */
@OptIn(UnstableApi::class)
class TrimSilenceProcessor : BaseAudioProcessor() {
  /** Frames left out since the last seek or new song. */
  var skippedFrames = 0L
    private set
  private var trimming = false
  private var leadingFrames = 0L
  private var seenSongs = TrimSilence.songsFromStart
  private var silentFrames = 0L

  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    val encoding = inputAudioFormat.encoding
    if (encoding != C.ENCODING_PCM_16BIT && encoding != C.ENCODING_PCM_FLOAT) {
      throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
    }
    return inputAudioFormat
  }

  override fun queueInput(inputBuffer: ByteBuffer) {
    val format = inputAudioFormat
    val float = format.encoding == C.ENCODING_PCM_FLOAT
    val frameBytes = format.bytesPerFrame
    val start = inputBuffer.position()
    val end = inputBuffer.limit()
    val frames = (end - start) / frameBytes
    if (frames == 0) return
    var firstSound = -1
    var lastSound = -1
    for (f in 0 until frames) {
      if (isSound(inputBuffer, start + f * frameBytes, format.channelCount, float)) {
        if (firstSound < 0) firstSound = f
        lastSound = f
      }
    }
    // Silence so far, as it goes out (for the end of the song).
    silentFrames = if (lastSound < 0) silentFrames + frames else (frames - 1 - lastSound).toLong()
    TrimSilence.silentMs = silentFrames * 1000 / format.sampleRate

    var keepFrom = 0
    if (trimming && TrimSilence.enabled) {
      val maxFrames = TrimSilence.MAX_LEADING_MS * format.sampleRate / 1000
      val silentHere = if (firstSound < 0) frames else firstSound
      val drop = minOf(silentHere.toLong(), maxFrames - leadingFrames).toInt().coerceAtLeast(0)
      keepFrom = drop
      leadingFrames += drop
      skippedFrames += drop
      if (firstSound >= 0 || leadingFrames >= maxFrames) trimming = false
    } else {
      trimming = false
    }
    val keepBytes = (frames - keepFrom) * frameBytes
    val out = replaceOutputBuffer(keepBytes)
    if (keepBytes > 0) {
      inputBuffer.position(start + keepFrom * frameBytes)
      out.put(inputBuffer)
    }
    inputBuffer.position(end)
    out.flip()
  }

  private fun isSound(buffer: ByteBuffer, at: Int, channels: Int, float: Boolean): Boolean {
    for (c in 0 until channels) {
      val v = if (float) abs(buffer.getFloat(at + c * 4)) else abs(buffer.getShort(at + c * 2) / 32768f)
      if (v > TrimSilence.THRESHOLD) return true
    }
    return false
  }

  /** A seek or a new song: a song loaded from its start has its leading silence trimmed. */
  override fun onFlush() {
    skippedFrames = 0
    leadingFrames = 0
    silentFrames = 0
    TrimSilence.silentMs = 0
    val songs = TrimSilence.songsFromStart
    trimming = TrimSilence.enabled && songs != seenSongs
    seenSongs = songs
  }

  override fun onReset() {
    skippedFrames = 0
    trimming = false
    silentFrames = 0
  }
}

/**
 * The player's audio chain: silence trimming, then the app's effects and the player's own
 * speed/pitch. It tells the player how much the trimming left out, so positions stay right.
 */
@OptIn(UnstableApi::class)
class TunewellAudioChain(private val trim: TrimSilenceProcessor, vararg effects: AudioProcessor) : AudioProcessorChain {
  private val inner = DefaultAudioSink.DefaultAudioProcessorChain(*effects)
  private val processors = arrayOf<AudioProcessor>(trim, *inner.audioProcessors)

  override fun getAudioProcessors(): Array<AudioProcessor> = processors
  override fun applyPlaybackParameters(playbackParameters: PlaybackParameters): PlaybackParameters = inner.applyPlaybackParameters(playbackParameters)
  override fun applySkipSilenceEnabled(skipSilenceEnabled: Boolean): Boolean = inner.applySkipSilenceEnabled(skipSilenceEnabled)
  override fun getMediaDuration(playoutDuration: Long): Long = inner.getMediaDuration(playoutDuration)
  override fun getSkippedOutputFrameCount(): Long = inner.skippedOutputFrameCount + trim.skippedFrames
}
