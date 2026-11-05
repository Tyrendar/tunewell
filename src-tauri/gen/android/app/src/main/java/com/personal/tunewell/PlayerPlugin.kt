package com.personal.tunewell

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture

@InvokeArg
class LoadArgs {
  lateinit var url: String
  var seq: Int = 0
  var startMs: Long = 0
}

@InvokeArg
class SeekArgs {
  var ms: Long = 0
}

@InvokeArg
class VolumeArgs {
  var volume: Float = 1f
}

@InvokeArg
class FxArgs {
  /** JSON: src/audio/dspEngine.ts FxConfig. */
  lateinit var config: String
}

@InvokeArg
class SoundArgs {
  /** JSON: src/audio/soundFx.ts SoundFxState. */
  lateinit var config: String
}

@InvokeArg
class NextArgs {
  lateinit var url: String
  lateinit var token: String
  var fadeMs: Long = 0
  var title: String? = null
  var artist: String? = null
  var album: String? = null
  var artworkUrl: String? = null
}

@InvokeArg
class AdoptArgs {
  var seq: Int = 0
}

@InvokeArg
class TrimArgs {
  var enabled: Boolean = false
}

@InvokeArg
class MetadataArgs {
  var title: String? = null
  var artist: String? = null
  var album: String? = null
  var artworkUrl: String? = null
}

/**
 * The UI's side of PlaybackService (src/player/nativeMedia.ts): commands go to the service's
 * player through a MediaController; its state goes back as events tagged with the load
 * they belong to (`seq`), so a previous song's late events are recognisable.
 */
@TauriPlugin
class PlayerPlugin(private val activity: Activity) : Plugin(activity) {
  private val main = Handler(Looper.getMainLooper())
  private var controller: ListenableFuture<MediaController>? = null
  private var seq = 0
  private var metadata = MediaMetadata.EMPTY

  override fun load(webView: WebView) {
    super.load(webView)
    // The queue runs in the page: keep its renderer alive while music plays with the screen off.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
    }
    val token = SessionToken(activity, ComponentName(activity, PlaybackService::class.java))
    val future = MediaController.Builder(activity, token).buildAsync()
    future.addListener({ future.get().addListener(listener) }, ContextCompat.getMainExecutor(activity))
    controller = future
    watchNetwork()
    watchDevices()
  }

  /**
   * Headphones or a Bluetooth device (car, speaker, earbuds) connected: told to the app, which
   * may start playing (Settings > Playback). No permission needed: only output devices' kinds.
   */
  private fun watchDevices() {
    val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    audio.registerAudioDeviceCallback(object : AudioDeviceCallback() {
      /** The first call lists what's already connected: not a connection. */
      private var initial = true
      private var lastAt = 0L

      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
        if (initial) {
          initial = false
          return
        }
        val kind = added.filter { it.isSink }.firstNotNullOfOrNull { kindOf(it.type) } ?: return
        // One device often appears as several (Bluetooth media and call audio): once.
        val now = System.currentTimeMillis()
        if (now - lastAt < 3000) return
        lastAt = now
        PlayerEvents.emit(JSObject().put("type", "device").put("kind", kind))
      }
    }, main)
  }

  private fun kindOf(type: Int): String? = when (type) {
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET -> "wired"
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER -> "bluetooth"
    else -> null
  }

  /** Mobile data (or any metered network) or not: audio quality follows it (Settings > Playback). */
  private fun metered(): Boolean {
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    return cm.isActiveNetworkMetered
  }

  private var lastMetered: Boolean? = null

  private fun reportNetwork() {
    val now = metered()
    if (now == lastMetered) return
    lastMetered = now
    PlayerEvents.emit(JSObject().put("type", "network").put("metered", now))
  }

  private fun watchNetwork() {
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = reportNetwork()
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = reportNetwork()
      override fun onLost(network: Network) = reportNetwork()
    })
  }

  /** Whether the network is metered now (the app asks at startup; changes come as "network" events). */
  @Command
  fun network(invoke: Invoke) {
    invoke.resolve(JSObject().put("metered", metered()))
  }

  /** Runs on the main thread once the controller is connected (controllers are single-threaded). */
  private fun withPlayer(invoke: Invoke, block: (MediaController) -> Unit) {
    val future = controller ?: return invoke.reject("The player isn't ready")
    future.addListener({
      try {
        block(future.get())
        invoke.resolve()
      } catch (e: Exception) {
        invoke.reject("Player command failed: ${e.message}")
      }
    }, ContextCompat.getMainExecutor(activity))
  }

  @Command
  fun load(invoke: Invoke) {
    val args = invoke.parseArgs(LoadArgs::class.java)
    withPlayer(invoke) { player ->
      seq = args.seq
      // From its start: its leading silence may be trimmed (Settings > Playback).
      if (args.startMs == 0L) TrimSilence.songsFromStart++
      player.setMediaItem(MediaItem.Builder().setUri(Uri.parse(args.url)).setMediaMetadata(metadata).build(), args.startMs)
      player.prepare()
    }
  }

  @Command
  fun play(invoke: Invoke) = withPlayer(invoke) { it.play() }

  @Command
  fun pause(invoke: Invoke) = withPlayer(invoke) { it.pause() }

  /** Unloads the song (the notification goes away once nothing is playing). */
  @Command
  fun stop(invoke: Invoke) = withPlayer(invoke) {
    it.stop()
    it.clearMediaItems()
  }

  @Command
  fun seek(invoke: Invoke) {
    val args = invoke.parseArgs(SeekArgs::class.java)
    withPlayer(invoke) { it.seekTo(args.ms) }
  }

  @Command
  fun volume(invoke: Invoke) {
    val args = invoke.parseArgs(VolumeArgs::class.java)
    withPlayer(invoke) { it.volume = args.volume.coerceIn(0f, 1f) }
  }

  /** Equalizer and loudness settings for the player's audio processor (glides to them). */
  @Command
  fun fx(invoke: Invoke) {
    val args = invoke.parseArgs(FxArgs::class.java)
    try {
      AudioFx.config = AudioFx.parse(args.config)
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject("Bad effects settings: ${e.message}")
    }
  }

  /** The next song, ahead of time (gapless, or crossfading into it with `fadeMs`). */
  @Command
  fun next(invoke: Invoke) {
    val args = invoke.parseArgs(NextArgs::class.java)
    val extras = android.os.Bundle().apply {
      putString("url", args.url)
      putString("token", args.token)
      putLong("fadeMs", args.fadeMs)
      putString("title", args.title)
      putString("artist", args.artist)
      putString("album", args.album)
      putString("artworkUrl", args.artworkUrl)
    }
    withPlayer(invoke) { it.sendCustomCommand(SessionCommand(PlaybackService.CMD_NEXT, android.os.Bundle.EMPTY), extras) }
  }

  /** The next song isn't coming after all (the queue changed). */
  @Command
  fun cancelNext(invoke: Invoke) = withPlayer(invoke) {
    it.sendCustomCommand(SessionCommand(PlaybackService.CMD_CANCEL_NEXT, android.os.Bundle.EMPTY), android.os.Bundle.EMPTY)
  }

  /** The app took over the song the player moved on to: its events now carry this load's `seq`. */
  @Command
  fun adopt(invoke: Invoke) {
    val args = invoke.parseArgs(AdoptArgs::class.java)
    withPlayer(invoke) { player ->
      seq = args.seq
      emitState(player, "state")
    }
  }

  /** Trim silence at songs' start and end (Settings > Playback). */
  @Command
  fun trim(invoke: Invoke) {
    TrimSilence.enabled = invoke.parseArgs(TrimArgs::class.java).enabled
    invoke.resolve()
  }

  /** What the notification and lock screen show; applies to the current song too. */
  @Command
  fun metadata(invoke: Invoke) {
    val args = invoke.parseArgs(MetadataArgs::class.java)
    withPlayer(invoke) { player ->
      metadata = MediaMetadata.Builder()
        .setTitle(args.title)
        .setArtist(args.artist)
        .setAlbumTitle(args.album)
        .setArtworkUri(args.artworkUrl?.let(Uri::parse))
        .build()
      val current = player.currentMediaItem
      if (current != null && player.mediaItemCount == 1) {
        player.replaceMediaItem(0, current.buildUpon().setMediaMetadata(metadata).build())
      }
    }
  }

  /** Rust waits here for the next batch of events (see PlayerEvents). */
  /** Speed, pitch, reverb and vocal removal: speed and pitch go to the player, the rest to SoundFxProcessor. */
  @Command
  fun sound(invoke: Invoke) {
    val config = try {
      SoundFx.parse(invoke.parseArgs(SoundArgs::class.java).config)
    } catch (e: Exception) {
      return invoke.reject("Bad sound settings: ${e.message}")
    }
    SoundFx.config = config
    withPlayer(invoke) { it.playbackParameters = PlaybackParameters(config.speed, config.pitch) }
  }

  @Command
  fun nextEvents(invoke: Invoke) = PlayerEvents.next(invoke)

  private val listener = object : Player.Listener {
    override fun onEvents(player: Player, events: Player.Events) {
      emitState(player, "state")
      if (player.isPlaying) startTicks() else stopTicks()
    }


    override fun onPlayerError(error: PlaybackException) {
      PlayerEvents.emit(JSObject().put("type", "error").put("seq", seq).put("code", error.errorCode).put("message", error.message ?: error.errorCodeName))
    }
  }

  private fun emitState(player: Player, type: String) {
    PlayerEvents.emit(
      JSObject()
        .put("type", type)
        .put("seq", seq)
        .put("state", player.playbackState) // 1 idle, 2 buffering, 3 ready, 4 ended
        .put("playWhenReady", player.playWhenReady)
        .put("playing", player.isPlaying)
        .put("position", player.currentPosition)
        .put("duration", player.duration) // C.TIME_UNSET (negative) while unknown
        .put("buffered", player.bufferedPosition)
        // How long it's been silent (Trim silence: the app moves on from a song's silent end).
        .put("silentMs", if (TrimSilence.enabled) TrimSilence.silentMs else 0L)
    )
  }

  /** The app is on screen (the seek bar is visible). */
  private var visible = true

  override fun onResume(activity: AppCompatActivity) {
    visible = true
  }

  override fun onPause(activity: AppCompatActivity) {
    visible = false
  }

  /**
   * Position updates while playing (the media element's timeupdate): smooth for the seek bar
   * on screen, less often in the background to save battery. Never more than 2 s apart: play
   * counting (PlayTracker.ts) takes bigger jumps for seeks.
   */
  private fun tickInterval() = if (visible) 500L else 1000L

  private val tick = object : Runnable {
    override fun run() {
      val player = controller?.takeIf { it.isDone }?.get() ?: return
      emitState(player, "time")
      main.postDelayed(this, tickInterval())
    }
  }

  private fun startTicks() {
    main.removeCallbacks(tick)
    main.postDelayed(tick, tickInterval())
  }

  private fun stopTicks() = main.removeCallbacks(tick)
}
