# Android

The Android app is the same app as Windows: the shared React UI and the Rust core
(library, playlists, cache) run unchanged. Android-specific parts:

| Part | Windows | Android |
|---|---|---|
| Music service (`services/tunewell_source`) | Python child processes | Python embedded in the app (Chaquopy), `src-tauri/src/source/android.rs` → `PythonPlugin.kt` → `bridge.py` |
| yt-dlp's JavaScript runtime | Node | QuickJS-ng, built from `src-tauri/android/quickjs` |
| Playback | WebView `<audio>` | ExoPlayer in a media service (`PlaybackService.kt`), via `src/player/nativeMedia.ts` |
| Media controls | Windows media session, tray | notification, lock screen, headset/Bluetooth buttons |
| Layout | sidebar + player bar | bottom tabs, mini player, full-screen player (`src/components/mobile`) |

Platform checks live in `src/platform/` (UI) and `#[cfg(target_os = "android")]` (Rust).

## Setup (once)

- Android Studio with SDK platform 37 and the NDK.
- User environment variables: `JAVA_HOME` = Android Studio's `jbr`, `ANDROID_HOME`, `NDK_HOME`.
- `JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=%USERPROFILE%\.gradle\jdk-sockets`
  (Gradle fails with "Unable to establish loopback connection" on the short `PB613~1.MAH` temp path).
- `rustup target add aarch64-linux-android x86_64-linux-android`
- Windows Developer Mode on (Tauri links the Rust library into the project with a symlink).
- Python 3.13 on the build machine (Chaquopy uses it to prepare the app's Python packages).

## Build

```
npx tauri android build --debug --apk --target aarch64 --target x86_64   # debug
npx tauri android build --apk --split-per-abi --target aarch64 --target x86_64   # release
```

Release APKs, one per processor: `apk/arm64/release/app-arm64-release.apk` (~23 MB, for
phones) and `apk/x86_64/release/` (the emulator), under `src-tauri/gen/android/app/build/outputs/`.
Debug builds are universal (`apk/universal/debug/`).
64-bit only: the embedded Python has no 32-bit builds.

Release signing uses `src-tauri/gen/android/keystore.properties` (git-ignored; format in
`app/build.gradle.kts`). Without it, release builds are signed with the debug key: fine
for testing, not for publishing.

## Network notes

- Google's Maven repository is blocked from this network; Gradle falls back to the
  `maven.myket.ir` mirror (`build.gradle.kts`, `buildSrc/build.gradle.kts`).
- The emulator can't reach YouTube directly (TLS is reset). Start it through the PC's proxy:
  `emulator -avd Medium_Phone_API_37.0 -http-proxy http://<proxy>`, with the address from
  Windows' proxy settings (it changes when the VPN restarts).
  A phone needs its own VPN.

## Keeping yt-dlp working

When YouTube changes, an older yt-dlp stops working. The app updates yt-dlp (and the
yt-dlp-ejs version it pins) itself, without a new APK (`services/tunewell_source/updates.py`):
a minute after start, at most once a day, it checks PyPI; a newer release is downloaded,
checked against PyPI's SHA-256, and used from the app's next start. Never while it runs:
other threads may be loading or using yt-dlp at that moment, and swapping it under them left a
mix of both versions that broke searching and playing until a restart. A release that doesn't
load at startup is set aside and the built-in one is used. Settings > Troubleshooting shows the version in use,
checks on demand, and can go back to the built-in version. Rebuilding the APK still updates
the built-in copy (`services/requirements-android.txt`).

## Behaviour worth knowing

- Back closes overlays, then returns to earlier pages; at the start it moves the app to
  the background (music keeps playing) instead of closing it.
- Between songs the native player is paused, not stopped: Android won't let a background
  app restart a stopped media service, so the next song couldn't start with the screen off.
- Songs are cached in the app's private storage (`/data/user/0/com.personal.tunewell/audio`),
  with the same size limit, expiry and protection (favorites, playlists in use) as Windows. No storage permission
  is needed; the location can't be changed on Android.
