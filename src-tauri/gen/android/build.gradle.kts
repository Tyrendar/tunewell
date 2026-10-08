buildscript {
    repositories {
        google()
        mavenCentral()
        // Google Maven is blocked on some networks; this mirror is only used when google() fails.
        maven("https://maven.myket.ir")
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.3.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
        // Chaquopy: Python embedded in the app, for the music service (services/tunewell_source).
        classpath("com.chaquo.python:gradle:17.0.0")
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
        // Google Maven is blocked on some networks; this mirror is only used when google() fails.
        maven("https://maven.myket.ir")
    }
}

// Tauri's Android libraries ask for an older SDK platform; build them with the app's
// (newer, backward compatible) one, so only one platform has to be installed.
subprojects {
    plugins.withId("com.android.library") {
        extensions.configure<com.android.build.api.variant.LibraryAndroidComponentsExtension> {
            finalizeDsl { it.compileSdk = 37 }
        }
    }
}

tasks.register("clean").configure {
    delete("build")
}

