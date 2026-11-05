package com.personal.tunewell

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import app.tauri.plugin.JSObject
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Plays the music, also with the app in the background or the screen off: a foreground
 * service with a media session, which gives the media notification, lock-screen controls,
 * Bluetooth/headset buttons, audio focus and pausing when headphones are unplugged.
 * Besides previous/play/next, the notification has 10 seconds back and forward.
 * The UI drives it through a MediaController (PlayerPlugin). The sound passes through the
 * app's silence trimming (TrimSilence), vocal removal and reverb (SoundFxProcessor), then its
 * equalizer and loudness gain (EqProcessor) on its way out; speed and pitch are the player's
 * playback parameters.
 *
 * Gapless and crossfade (Android, Settings > Playback): the app tells the service the next song
 * ahead of time ("tunewell.next"). Gapless: it's added after the playing one, in the same
 * player. Crossfade: a second player starts it a few seconds before the end, the two fade into
 * each other, and the session moves to the second player. Either way, "advanced" tells the app.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
  private var session: MediaSession? = null
  private val main = Handler(Looper.getMainLooper())
  private val attributes = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
  /** The playing player and the spare (for crossfades), each behind the app's queue. */
  private lateinit var wrapped: Array<QueueInUiPlayer>
  private var active = 0
  /** The next song, told ahead of time. */
  private var next: Next? = null
  private var fading: Runnable? = null

  private data class Next(val item: MediaItem, val token: String, val fadeMs: Long)

  private fun buildPlayer(handlesFocus: Boolean): ExoPlayer {
    val renderers = object : DefaultRenderersFactory(this) {
      override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
        DefaultAudioSink.Builder(context)
          .setEnableFloatOutput(enableFloatOutput)
          .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
          // Silence trimming first (it sees the song as it is), then vocal removal and reverb,
          // then the equalizer and loudness gain; speed and pitch last (the player's own).
          .setAudioProcessorChain(TunewellAudioChain(TrimSilenceProcessor(), SoundFxProcessor(), EqProcessor()))
          .build()
    }
    return ExoPlayer.Builder(this, renderers)
      .setAudioAttributes(attributes, handlesFocus)
      .setHandleAudioBecomingNoisy(handlesFocus)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .setSeekBackIncrementMs(SKIP_MS)
      .setSeekForwardIncrementMs(SKIP_MS)
      .build()
  }

  override fun onCreate() {
    super.onCreate()
    wrapped = arrayOf(QueueInUiPlayer(buildPlayer(true)), QueueInUiPlayer(buildPlayer(false)))
    wrapped.forEachIndexed { i, w -> w.inner.addListener(gaplessListener(i)) }
    val openApp = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val back10 = CommandButton.Builder(CommandButton.ICON_SKIP_BACK_10)
      .setDisplayName("Back 10 seconds")
      .setPlayerCommand(Player.COMMAND_SEEK_BACK)
      .setSlots(CommandButton.SLOT_OVERFLOW)
      .build()
    val forward10 = CommandButton.Builder(CommandButton.ICON_SKIP_FORWARD_10)
      .setDisplayName("Forward 10 seconds")
      .setPlayerCommand(Player.COMMAND_SEEK_FORWARD)
      .setSlots(CommandButton.SLOT_OVERFLOW)
      .build()
    session = MediaSession.Builder(this, wrapped[0])
      .setSessionActivity(openApp)
      .setMediaButtonPreferences(listOf(back10, forward10))
      .setCallback(callback)
      .build()
  }

  /** The app's own commands (the next song ahead of time), for its own controller only. */
  private val callback = object : MediaSession.Callback {
    override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
      val result = super.onConnect(session, controller)
      if (controller.packageName != packageName) return result
      val commands = result.availableSessionCommands.buildUpon()
        .add(SessionCommand(CMD_NEXT, Bundle.EMPTY))
        .add(SessionCommand(CMD_CANCEL_NEXT, Bundle.EMPTY))
        .build()
      // Player commands: the builder's default (all of them); only the session commands are added.
      return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
        .setAvailableSessionCommands(commands)
        .build()
    }

    override fun onCustomCommand(
      session: MediaSession, controller: MediaSession.ControllerInfo, customCommand: SessionCommand, args: Bundle,
    ): ListenableFuture<SessionResult> {
      when (customCommand.customAction) {
        CMD_NEXT -> prepareNext(args)
        CMD_CANCEL_NEXT -> cancelNext()
      }
      return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
    }
  }

  private val player get() = wrapped[active].inner

  private fun prepareNext(args: Bundle) {
    cancelNext()
    val url = args.getString("url") ?: return
    val metadata = MediaMetadata.Builder()
      .setTitle(args.getString("title"))
      .setArtist(args.getString("artist"))
      .setAlbumTitle(args.getString("album"))
      .setArtworkUri(args.getString("artworkUrl")?.let(Uri::parse))
      .build()
    val n = Next(MediaItem.Builder().setUri(Uri.parse(url)).setMediaMetadata(metadata).build(), args.getString("token") ?: "", args.getLong("fadeMs"))
    next = n
    if (n.fadeMs <= 0) {
      // Gapless: right after the playing one, in the same player.
      while (player.mediaItemCount > 1) player.removeMediaItem(player.mediaItemCount - 1)
      player.addMediaItem(n.item)
    } else {
      main.post(watchForFade)
    }
  }

  private fun cancelNext() {
    next = null
    main.removeCallbacks(watchForFade)
    val p = player
    while (p.mediaItemCount > 1 && p.currentMediaItemIndex < p.mediaItemCount - 1) p.removeMediaItem(p.mediaItemCount - 1)
  }

  /** Gapless: the player moved on to the added song by itself. */
  private fun gaplessListener(index: Int) = object : Player.Listener {
    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      if (index != active || reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) return
      val n = next ?: return
      next = null
      val p = wrapped[index].inner
      while (p.currentMediaItemIndex > 0) p.removeMediaItem(0)
      android.util.Log.i(TAG, "gapless: on to the next song")
      PlayerEvents.emit(JSObject().put("type", "advanced").put("token", n.token))
    }
  }

  /** Crossfade: starts the next song when the playing one is that close to its end. */
  private val watchForFade = object : Runnable {
    override fun run() {
      val n = next ?: return
      if (n.fadeMs <= 0) return
      val p = player
      val left = p.duration - p.currentPosition
      val ended = p.playbackState == Player.STATE_ENDED
      if (ended || (p.isPlaying && p.duration > 0 && left <= n.fadeMs)) {
        startCrossfade(n)
        return
      }
      main.postDelayed(this, 200)
    }
  }

  private fun startCrossfade(n: Next) {
    next = null
    val from = wrapped[active]
    val to = wrapped[1 - active]
    fading?.let { main.removeCallbacks(it) }
    // The incoming song gets the speed and volume set for the player, silent at first.
    to.inner.playbackParameters = from.inner.playbackParameters
    to.userVolume = from.userVolume
    to.gain = 0f
    to.inner.setMediaItem(n.item)
    to.inner.prepare()
    to.inner.play()
    // Audio focus and the session move to the incoming player (the outgoing one lets go first).
    from.inner.setAudioAttributes(attributes, false)
    from.inner.setHandleAudioBecomingNoisy(false)
    to.inner.setAudioAttributes(attributes, true)
    to.inner.setHandleAudioBecomingNoisy(true)
    active = 1 - active
    session?.player = to
    android.util.Log.i(TAG, "crossfade: ${n.fadeMs} ms into the next song")
    PlayerEvents.emit(JSObject().put("type", "advanced").put("token", n.token))

    val fadeMs = n.fadeMs.toDouble()
    var startedAt = -1L
    val waitedSince = System.currentTimeMillis()
    val ramp = object : Runnable {
      override fun run() {
        val now = System.currentTimeMillis()
        if (startedAt < 0) {
          // The fade starts once the incoming song is actually playing (or after 3 s regardless).
          if (!to.inner.isPlaying && now - waitedSince < 3000) {
            main.postDelayed(this, 50)
            return
          }
          startedAt = now
        }
        val t = ((now - startedAt) / fadeMs).coerceIn(0.0, 1.0)
        // Equal power: the overall loudness stays even through the fade.
        to.gain = sin(t * PI / 2).toFloat()
        from.gain = cos(t * PI / 2).toFloat()
        if (t < 1.0) {
          main.postDelayed(this, 50)
        } else {
          from.inner.stop()
          from.inner.clearMediaItems()
          from.gain = 1f
          fading = null
        }
      }
    }
    fading = ramp
    main.post(ramp)
  }

  companion object {
    /** The notification's back / forward buttons skip this much. */
    const val SKIP_MS = 10_000L
    const val CMD_NEXT = "tunewell.next"
    const val CMD_CANCEL_NEXT = "tunewell.cancelNext"
    private const val TAG = "TunewellPlayer"
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

  /** Swiped away from recents: keep playing music, otherwise stop. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    val player = session?.player
    if (player == null || !player.playWhenReady || player.mediaItemCount == 0) stopSelf()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    session?.release()
    if (this::wrapped.isInitialized) wrapped.forEach { it.inner.release() }
    session = null
    super.onDestroy()
  }
}

/**
 * The queue lives in the app's UI, so the player holds one song at a time (two, briefly, for
 * gapless). Next/previous (notification, lock screen, headset, car) are always offered and go to
 * the UI's queue. Its volume is the app's volume times a crossfade's gain.
 */
@OptIn(UnstableApi::class)
private class QueueInUiPlayer(val inner: ExoPlayer) : ForwardingPlayer(inner) {
  var userVolume = 1f
  var gain = 1f
    set(value) {
      field = value
      inner.volume = userVolume * value
    }

  private val queueCommands = intArrayOf(
    COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
  )

  override fun getAvailableCommands(): Player.Commands =
    super.getAvailableCommands().buildUpon().addAll(*queueCommands).build()

  override fun isCommandAvailable(command: Int): Boolean = command in queueCommands || super.isCommandAvailable(command)

  override fun setVolume(volume: Float) {
    userVolume = volume
    inner.volume = volume * gain
  }

  override fun getVolume(): Float = userVolume

  override fun seekToNext() = PlayerEvents.action("nexttrack")
  override fun seekToNextMediaItem() = PlayerEvents.action("nexttrack")
  override fun seekToPrevious() = PlayerEvents.action("previoustrack")
  override fun seekToPreviousMediaItem() = PlayerEvents.action("previoustrack")
}
