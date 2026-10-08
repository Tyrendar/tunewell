# QuickJS-ng (Android only)

The JavaScript runtime yt-dlp uses on Android for YouTube's playback challenges
(desktop uses Node). Built by `src-tauri/gen/android/app/build.gradle.kts`
(`buildQuickJs`) with the NDK into `libqjs.so`: an executable named like a library,
so Android installs it where apps may run programs.

- `quickjs-amalgam.c`, `quickjs.h`, `quickjs-libc.h`: QuickJS-ng **v0.17.0**, unmodified,
  from `quickjs-amalgam.zip` at https://github.com/quickjs-ng/quickjs/releases/tag/v0.17.0
  (MIT licence, see the top of `quickjs-amalgam.c`).
- `qjs_main.c`: ours; the small command line yt-dlp needs (`--help`, `--script FILE`).

To update: replace the three files with a newer release's amalgamation.
