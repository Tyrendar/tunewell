import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
    id("com.chaquo.python")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "com.personal.tunewell"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.personal.tunewell"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
    testOptions {
        // The audio engine's tests share their test vectors with the TypeScript engine's.
        unitTests.all { it.systemProperty("tunewell.contracts", rootProject.projectDir.resolve("../../../contracts").canonicalPath) }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

// Release signing: your key from src-tauri/gen/android/keystore.properties (git-ignored):
//   storeFile=C:/path/to/tunewell.jks
//   storePassword=...
//   keyAlias=tunewell
//   keyPassword=...
// Without it, release builds are signed with the debug key: installable for testing,
// but not for publishing (and not updatable by a properly signed build later).
val keystoreProperties = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}
android {
    signingConfigs {
        create("release") {
            if (keystoreProperties.isEmpty) {
                initWith(getByName("debug"))
            } else {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }
    buildTypes.getByName("release").signingConfig = signingConfigs.getByName("release")
}

// QuickJS: the JavaScript runtime yt-dlp needs for YouTube's playback challenges
// (src-tauri/android/quickjs). Compiled with the NDK into an executable named libqjs.so,
// so Android installs it, executable, with the app's native libraries.
val quickjsSrc = file("../../../android/quickjs")
val quickjsOut = layout.buildDirectory.dir("quickjs/jniLibs").get().asFile
val buildQuickJs = tasks.register("buildQuickJs") {
    inputs.dir(quickjsSrc)
    outputs.dir(quickjsOut)
    doLast {
        val ndk = System.getenv("NDK_HOME")?.let(::File) ?: android.ndkDirectory
        val host = when {
            org.gradle.internal.os.OperatingSystem.current().isWindows -> "windows-x86_64"
            org.gradle.internal.os.OperatingSystem.current().isMacOsX -> "darwin-x86_64"
            else -> "linux-x86_64"
        }
        val clang = ndk.resolve("toolchains/llvm/prebuilt/$host/bin/clang" + if (host.startsWith("windows")) ".exe" else "")
        for ((abi, triple) in listOf("arm64-v8a" to "aarch64-linux-android24", "x86_64" to "x86_64-linux-android24")) {
            val out = quickjsOut.resolve(abi).resolve("libqjs.so")
            out.parentFile.mkdirs()
            project.providers.exec {
                commandLine(
                    clang.path, "--target=$triple", "-O2", "-fPIE", "-pie", "-s",
                    "-DQJS_BUILD_LIBC", "-D_GNU_SOURCE", "-w",
                    "-I", quickjsSrc.path,
                    quickjsSrc.resolve("quickjs-amalgam.c").path, quickjsSrc.resolve("qjs_main.c").path,
                    "-lm", "-o", out.path,
                )
            }.result.get().assertNormalExitValue()
        }
    }
}
android.sourceSets.getByName("main").jniLibs.srcDir(quickjsOut)
// Unpack native libraries at install: programs can only be run from that folder.
android.packaging.jniLibs.useLegacyPackaging = true
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach { dependsOn(buildQuickJs) }

// The music service is the desktop app's Python package, run inside the app.
// Python 3.13 matches the desktop setup (and the build machine's Python, which Chaquopy uses).
val servicesDir = file("../../../../services")
chaquopy {
    defaultConfig {
        version = "3.13"
        pip {
            install("-r", servicesDir.resolve("requirements-android.txt").path)
        }
    }
    sourceSets {
        getByName("main") {
            // Only the package: not the desktop venv, tests or tools next to it.
            srcDir(servicesDir)
            include("tunewell_source/**")
            exclude("**/__pycache__/**")
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    // Native playback: background audio, media notification, lock screen, headset buttons.
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-session:1.11.1")
    testImplementation("junit:junit:4.13.2")
    // JSON on the JVM for unit tests (Android's own org.json is only there on a device).
    testImplementation("org.json:json:20240303")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
