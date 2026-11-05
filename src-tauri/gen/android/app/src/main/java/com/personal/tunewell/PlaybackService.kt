package com.personal.tunewell

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * Plays the music, also with the app in the background or the screen off: a foreground
 * service with a media session, which gives the media notification, lock-screen controls,
 * Bluetooth/headset buttons, audio focus and pausing when headphones are unplugged.
 * Besides previous/play/next, the notification has 10 seconds back and forward.
 * The UI drives it through a MediaController (PlayerPlugin). The sound passes through the
 * app's silence trimming (TrimSilence), vocal removal and reverb (SoundFxProcessor), then its
 * equalizer and loudness gain (EqProcessor) on its way out; speed and pitch are the player's
 * playback parameters.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
  private var session: MediaSession? = null

  override fun onCreate() {
    super.onCreate()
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
    val player = ExoPlayer.Builder(this, renderers)
      .setAudioAttributes(
        AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
        /* handleAudioFocus = */ true,
      )
      .setHandleAudioBecomingNoisy(true)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .setSeekBackIncrementMs(SKIP_MS)
      .setSeekForwardIncrementMs(SKIP_MS)
      .build()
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
    session = MediaSession.Builder(this, QueueInUiPlayer(player))
      .setSessionActivity(openApp)
      .setMediaButtonPreferences(listOf(back10, forward10))
      .build()
  }

  companion object {
    /** The notification's back / forward buttons skip this much. */
    const val SKIP_MS = 10_000L
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

  /** Swiped away from recents: keep playing music, otherwise stop. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    val player = session?.player
    if (player == null || !player.playWhenReady || player.mediaItemCount == 0) stopSelf()
  }

  override fun onDestroy() {
    session?.run {
      player.release()
      release()
    }
    session = null
    super.onDestroy()
  }
}

/**
 * The queue lives in the app's UI, so the player holds one song at a time. Next/previous
 * (notification, lock screen, headset, car) are always offered and go to the UI's queue.
 */
private class QueueInUiPlayer(player: Player) : ForwardingPlayer(player) {
  private val queueCommands = intArrayOf(
    COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
  )

  override fun getAvailableCommands(): Player.Commands =
    super.getAvailableCommands().buildUpon().addAll(*queueCommands).build()

  override fun isCommandAvailable(command: Int): Boolean = command in queueCommands || super.isCommandAvailable(command)

  override fun seekToNext() = PlayerEvents.action("nexttrack")
  override fun seekToNextMediaItem() = PlayerEvents.action("nexttrack")
  override fun seekToPrevious() = PlayerEvents.action("previoustrack")
  override fun seekToPreviousMediaItem() = PlayerEvents.action("previoustrack")
}
