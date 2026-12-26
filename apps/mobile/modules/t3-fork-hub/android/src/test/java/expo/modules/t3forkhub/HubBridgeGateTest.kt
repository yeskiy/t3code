package expo.modules.t3forkhub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HubBridgeGateTest {
  private val secret = "a".repeat(64)
  private val gate = HubBridgeGate(secret, 4000)
  private val host = mapOf("host" to "127.0.0.1:4000")
  private val upgrade = host + ("upgrade" to "websocket")
  private val device = "/api/device-hub/vendor/serve-sim"

  private fun admit(method: String, path: String, headers: Map<String, String> = host) =
    gate.admit(method, "/$secret/0$path", headers)

  private fun admits(method: String, path: String, headers: Map<String, String> = host) =
    assertEquals(path, admit(method, path, headers))

  private fun refuses(method: String, path: String, headers: Map<String, String> = host) =
    assertNull("$method $path", admit(method, path, headers))

  @Test
  fun admitsThePathsThatCarryTheirOwnTicket() {
    admits("GET", "/api/assets/tok.sig/a.png")
    admits("HEAD", "/api/assets/tok.sig/a..b.png?v=1")
    admits("POST", "/api/attachments/upload/tok.sig")
    admits("GET", "/api/voice/synthesis/audio?token=t&at=3")
    admits("GET", "/api/preview-stream/download?wsTicket=t")
    admits("POST", "/api/preview-stream/upload?wsTicket=t")
    admits("GET", "/api/preview-stream/ws?wsTicket=t", upgrade)
    admits("GET", "/api/preview/tunnel?wsTicket=t&port=5173", upgrade)
    admits("GET", "$device/helper/d/stream.avcc?wsTicket=t")
    admits("GET", "$device/helper/ws?wsTicket=t", upgrade)
    admits("GET", "/api/device-hub/vendor/serve-emu/ws?wsTicket=t", upgrade)
    admits("OPTIONS", "$device/helper/d/webrtc/offer?wsTicket=t")
    admits("POST", "$device/helper/d/webrtc/close?wsTicket=t")
    admits("POST", "/api/device-hub/vendor/serve-emu/api/screenshot?device=d&wsTicket=t")
  }

  @Test
  fun refusesARequestWithoutTheSecret() {
    listOf("", "/0", "/${"b".repeat(64)}/0", "/${secret.dropLast(1)}/0", "/${secret}a/0").forEach {
      assertNull(it, gate.admit("GET", "$it/api/assets/tok/a.png", host))
    }
    assertNull(gate.admit("GET", "http://127.0.0.1:4000/$secret/0/api/assets/tok/a.png", host))
    listOf("/$secret", "/$secret/0", "/$secret/api/assets/tok/a.png", "/$secret/x/api/assets/tok/a.png")
      .forEach { assertNull(it, gate.admit("GET", it, host)) }
  }

  @Test
  fun refusesAnotherHostName() {
    refuses("GET", "/api/assets/tok/a.png", mapOf("host" to "evil.example:4000"))
    refuses("GET", "/api/assets/tok/a.png", mapOf("host" to "127.0.0.1:4001"))
    refuses("GET", "/api/assets/tok/a.png", mapOf("host" to "127.0.0.1:4000, evil.example"))
    refuses("GET", "/api/assets/tok/a.png", emptyMap())
  }

  @Test
  fun refusesAPathThatCanChangeLater() {
    listOf("../auth/session", "tok/./a.png", "%2e%2e/auth/session", "tok%2Fa", "..\\auth", "%5c..", "/a.png")
      .forEach { refuses("GET", "/api/assets/$it") }
  }

  @Test
  fun refusesEachOtherPathAndMethod() {
    refuses("GET", "/")
    refuses("GET", "/.well-known/t3/environment")
    refuses("POST", "/oauth/token")
    refuses("GET", "/ws", upgrade)
    refuses("GET", "/ws/voice", upgrade)
    refuses("POST", "/api/auth/websocket-ticket")
    refuses("GET", "/api/orchestration/snapshot")
    refuses("GET", "/api/voice/synthesis/timings")
    refuses("GET", "/api/device-hub/api/devices")
    refuses("GET", "/api/device-hub/api/devices/ws", upgrade)
    refuses("POST", "$device/api/stream-settings")
    refuses("POST", "/api/assets/tok/a.png")
    refuses("DELETE", "/api/assets/tok/a.png")
    refuses("GET", "/api/attachments/upload/tok")
    refuses("PUT", "/api/attachments/upload/tok")
    refuses("POST", "/api/attachments/upload/tok/more")
    refuses("POST", "/api/attachments/other/tok")
    refuses("GET", "/api/assets")
  }

  @Test
  fun admitsAnUpgradeOnlyOnASocketPath() {
    refuses("GET", "/api/assets/tok/a.png", upgrade)
    refuses("POST", "/api/attachments/upload/tok", upgrade)
    refuses("GET", "/api/preview/tunnel?wsTicket=t")
    refuses("GET", "/api/preview-stream/ws?wsTicket=t")
    refuses("POST", "/api/preview/tunnel?wsTicket=t", upgrade)
  }

  @Test
  fun givesThePcOnlyTheHeadersThatItNeeds() {
    val headers = mapOf(
      "authorization" to "Bearer t",
      "cookie" to "t3=1",
      "dpop" to "proof",
      "host" to "127.0.0.1:4000",
      "origin" to "http://127.0.0.1:4000",
      "range" to "bytes=0-1",
      "referer" to "http://127.0.0.1:4000/$secret/api/assets/tok/a.html",
      "sec-fetch-mode" to "cors",
      "x-forwarded-for" to "1.2.3.4"
    )
    assertEquals(setOf("range", "sec-fetch-mode"), HubBridgeGate.forwarded(headers).keys)
  }
}
