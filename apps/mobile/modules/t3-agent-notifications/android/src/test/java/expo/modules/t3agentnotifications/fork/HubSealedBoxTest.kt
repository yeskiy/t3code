package expo.modules.t3agentnotifications.fork

import java.io.File
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], manifest = Config.NONE)
class HubSealedBoxTest {
  private fun bytes(text: String) = Base64.getUrlDecoder().decode(text)

  private val key = HubSealedBox.privateKey(bytes("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"))
  private val point = bytes(
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
  )
  private val auth = bytes("BTBZMqHH6r4Tts7J_aSIgg")
  private val sealed = bytes(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmY" +
      "WAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyou" +
      "BWLVWGNWQexSgSxsj_Qulcy4a-fN"
  )

  @Test
  fun opensTheRfc8291Message() = assertEquals(
    "When I grow up, I want to be a watermelon",
    HubSealedBox.open(sealed, key, point, auth)?.toString(Charsets.UTF_8)
  )

  @Test
  fun refusesAnyChange() {
    for (index in listOf(0, 16, 20, 21, 50, 86, sealed.size - 1)) {
      val changed = sealed.copyOf().also { it[index] = (it[index].toInt() xor 1).toByte() }
      assertNull("byte $index", HubSealedBox.open(changed, key, point, auth))
    }
    assertNull(HubSealedBox.open(sealed.copyOf(100), key, point, auth))
    assertNull(HubSealedBox.open(ByteArray(0), key, point, auth))
    assertNull(HubSealedBox.open(sealed, key, point, ByteArray(16)))
  }

  @Test
  fun refusesAKeyThatIsNotOnTheCurve() {
    assertNotNull(HubSealedBox.publicKey(point))
    assertNull(HubSealedBox.publicKey(point.copyOf().also { it[0] = 2 }))
    assertNull(HubSealedBox.publicKey(point.copyOf().also { it[64] = 0 }))
    assertNull(HubSealedBox.publicKey(byteArrayOf(4) + ByteArray(64) { -1 }))
  }

  @Test
  fun opensTheMessageThatThePcSealed() {
    val fixture = generateSequence(File("").absoluteFile) { it.parentFile }
      .map { File(it, "apps/server/src/fork/hub/testdata/hub-sealed-v1.json") }
      .first { it.isFile }
    val data = JSONObject(fixture.readText())
    val clear = HubSealedBox.open(
      bytes(data.getString("sealed")),
      HubSealedBox.privateKey(bytes(data.getString("testOnlyReceiverPrivateKey"))),
      bytes(data.getString("testOnlyReceiverPublicKey")),
      bytes(data.getString("testOnlyAuthSecret"))
    )
    assertEquals(data.getString("clear"), clear?.toString(Charsets.UTF_8))
  }
}
