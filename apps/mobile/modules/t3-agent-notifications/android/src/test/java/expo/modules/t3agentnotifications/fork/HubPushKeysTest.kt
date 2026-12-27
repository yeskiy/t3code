package expo.modules.t3agentnotifications.fork

import android.content.Context
import java.math.BigInteger
import java.security.ProviderException
import java.util.Base64
import javax.crypto.KeyGenerator
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

internal fun aesKey() = KeyGenerator.getInstance("AES").run {
  init(256)
  generateKey()
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 36], manifest = Config.NONE)
class HubPushKeysTest {
  private val prefs = RuntimeEnvironment.getApplication()
    .getSharedPreferences("keys-test", Context.MODE_PRIVATE)
  private val aes = aesKey()
  private val keys = HubPushKeys(prefs) { aes }

  private fun assertSame(a: HubPushKeys.Keys, b: HubPushKeys.Keys) {
    assertArrayEquals(a.scalar, b.scalar)
    assertArrayEquals(a.publicPoint, b.publicPoint)
    assertEquals(a.secrets.keys, b.secrets.keys)
    a.secrets.forEach { (id, secret) -> assertArrayEquals(secret, b.secrets[id]) }
  }

  @Test
  fun keepsTheKeysOfTheSamePcs() {
    val first = keys.update(setOf("a", "b"))
    assertEquals(32, first.scalar.size)
    assertEquals(65, first.publicPoint.size)
    assertTrue(first.secrets.values.all { it.size == 16 })
    assertFalse(first.secrets["a"].contentEquals(first.secrets["b"]))
    assertSame(first, keys.update(setOf("a", "b")))
    assertSame(first, HubPushKeys(prefs) { aes }.load()!!)
  }

  @Test
  fun aRemovedPcGetsANewSecretWhenItReturns() {
    val first = keys.update(setOf("a", "b"))
    assertEquals(setOf("b"), keys.update(setOf("b")).secrets.keys)
    val back = keys.update(setOf("a", "b"))
    assertArrayEquals(first.publicPoint, back.publicPoint)
    assertArrayEquals(first.secrets["b"], back.secrets["b"])
    assertFalse(first.secrets["a"].contentEquals(back.secrets["a"]))
  }

  @Test
  fun theStoredTextDoesNotHoldTheKey() {
    val scalar = keys.update(setOf("a")).scalar
    val stored = prefs.all.values.joinToString()
    val bytes = Base64.getUrlDecoder().decode(stored).toString(Charsets.ISO_8859_1)
    listOf(
      Base64.getUrlEncoder().withoutPadding().encodeToString(scalar),
      Base64.getEncoder().withoutPadding().encodeToString(scalar),
      BigInteger(1, scalar).toString(16),
      "scalar"
    ).forEach {
      assertFalse(stored.contains(it))
      assertFalse(bytes.contains(it))
    }
  }

  @Test
  fun aBrokenValueOrAnotherWrappingKeyGivesNewKeys() {
    val first = keys.update(setOf("a"))
    val name = prefs.all.keys.single()
    val stored = prefs.getString(name, null)!!
    listOf("", "?", "AAAA", stored.dropLast(4), "A".repeat(200)).forEach {
      prefs.edit().putString(name, it).commit()
      assertNull(it, keys.load())
    }
    prefs.edit().putString(name, stored).commit()
    assertNull(HubPushKeys(prefs) { aesKey() }.load())
    assertNull(HubPushKeys(prefs) { throw ProviderException() }.load())
    assertNotNull(keys.load())
    prefs.edit().putString(name, stored.dropLast(4)).commit()
    assertFalse(first.publicPoint.contentEquals(keys.update(setOf("a")).publicPoint))
  }

  @Test
  fun deleteLeavesNoValue() {
    keys.update(setOf("a"))
    keys.delete()
    assertNull(keys.load())
    assertTrue(prefs.all.isEmpty())
  }
}
