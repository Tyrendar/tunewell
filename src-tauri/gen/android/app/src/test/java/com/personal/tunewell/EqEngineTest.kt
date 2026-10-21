package com.personal.tunewell

import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** EqEngine must do what src/audio/dspEngine.ts does: both are checked against contracts/dsp_vectors.json. */
class EqEngineTest {
  private val vectors: JSONObject by lazy {
    val dir = System.getProperty("tunewell.contracts") ?: "../../../../contracts"
    JSONObject(File(dir, "dsp_vectors.json").readText())
  }

  /** The test sound of dspEngine.test.ts signal(): two tones, a click every 997th frame. */
  private fun signal(frames: Int, channels: Int, sampleRate: Int): FloatArray {
    val buf = FloatArray(frames * channels)
    for (n in 0 until frames) for (ch in 0 until channels) {
      var v = 0.4 * sin(2 * PI * 440 * n / sampleRate + ch) + 0.2 * sin(2 * PI * 3100 * n / sampleRate + ch)
      if (n % 997 == 0) v += 0.3
      buf[n * channels + ch] = v.toFloat()
    }
    return buf
  }

  @Test
  fun coefficientsMatchTheTypeScriptEngine() {
    val cases = vectors.getJSONArray("coefficients")
    assertTrue(cases.length() > 0)
    for (i in 0 until cases.length()) {
      val c = cases.getJSONObject(i)
      val k = EqMath.coefficients(c.getString("type"), c.getDouble("freq"), c.getDouble("gainDb"), c.getDouble("q"), c.getInt("sampleRate"))
      for ((name, value) in listOf("a1" to k.a1, "a2" to k.a2, "a3" to k.a3, "m0" to k.m0, "m1" to k.m1, "m2" to k.m2)) {
        assertEquals("${c.getString("type")} $name", c.getDouble(name), value, 1e-12)
      }
    }
  }

  @Test
  fun processingMatchesTheTypeScriptEngine() {
    val cases = vectors.getJSONArray("processing")
    for (i in 0 until cases.length()) {
      val c = cases.getJSONObject(i)
      val sampleRate = c.getInt("sampleRate")
      val channels = c.getInt("channels")
      val frames = c.getInt("frames")
      val chunk = c.getInt("chunk")
      val every = c.getInt("every")
      val steps = c.getJSONArray("steps")
      val engine = EqEngine(sampleRate, channels)
      val buf = signal(frames, channels, sampleRate)
      var at = 0
      while (at < frames) {
        for (s in 0 until steps.length()) {
          val step = steps.getJSONObject(s)
          val stepAt = step.getInt("at")
          if (stepAt >= at && stepAt < at + chunk) {
            engine.setConfig(AudioFx.parse(step.getJSONObject("config").toString()), step.optBoolean("snap", false))
          }
        }
        val n = minOf(chunk, frames - at)
        engine.process(buf, n, at * channels)
        at += chunk
      }
      val expected = c.getJSONArray("output")
      var j = 0
      for (idx in buf.indices step every) {
        val want = expected.getDouble(j++)
        assertTrue("${c.getString("name")} sample $idx: ${buf[idx]} vs $want", abs(buf[idx] - want) < 2e-6)
      }
      assertEquals(expected.length(), j)
    }
  }

  @Test
  fun withEverythingOffTheSoundIsUntouchedOnlyDelayed() {
    val engine = EqEngine(48_000, 2)
    engine.setConfig(FxConfig.OFF, true)
    val input = signal(4000, 2, 48_000)
    val out = input.copyOf()
    engine.process(out, 4000)
    val d = engine.latencyFrames * 2
    assertEquals(239, engine.latencyFrames)
    assertArrayEquals(input.copyOfRange(0, input.size - d), out.copyOfRange(d, out.size), 0f)
  }

  @Test
  fun limiterKeepsPeaksUnderTheCeiling() {
    val engine = EqEngine(44_100, 2)
    val loud = """{"eqEnabled":true,"preampDb":0,"gainDb":12,"limiter":true,"ceilingDb":-1,
      "bands":[{"id":"a","type":"lowshelf","freq":100,"gainDb":9,"q":0.7,"channel":"both","enabled":true}]}"""
    engine.setConfig(AudioFx.parse(loud), true)
    val buf = signal(44_100, 2, 44_100)
    engine.process(buf, 44_100)
    val ceiling = Math.pow(10.0, -1.0 / 20)
    assertTrue(buf.all { abs(it) <= ceiling + 1e-6 })
  }

  @Test
  fun badSettingsAreCleanedUp() {
    val c = AudioFx.parse("""{"eqEnabled":true,"preampDb":99,"gainDb":-99,"limiter":true,"ceilingDb":5,
      "bands":[{"id":"a","type":"wobble","freq":100},{"id":"b","type":"peaking","freq":100,"gainDb":80,"q":1,"channel":"both","enabled":true}]}""")
    assertEquals(12.0, c.preampDb, 0.0)
    assertEquals(-30.0, c.gainDb, 0.0)
    assertEquals(0.0, c.ceilingDb, 0.0)
    assertEquals(listOf("b"), c.bands.map { it.id })
    assertEquals(24.0, c.bands[0].gainDb, 0.0)
  }
}
