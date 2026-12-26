package expo.modules.t3forkhub

import java.security.MessageDigest

private class Door(path: String, val methods: Set<String>, val socket: Boolean = false) {
  val path = Regex(path)
}

private val READ = setOf("GET", "HEAD")
private val GET = setOf("GET")
private val POST = setOf("POST")

// The server checks a signature or a ticket in the address of each of these paths.
private val DOORS = listOf(
  Door("/api/assets/.+", READ),
  Door("/api/attachments/upload/[^/]+", POST),
  Door("/api/voice/synthesis/audio", GET),
  Door("/api/preview-stream/download", GET),
  Door("/api/preview-stream/upload", POST),
  Door("/api/preview-stream/ws", GET, socket = true),
  Door("/api/preview/tunnel", GET, socket = true),
  Door("/api/device-hub/vendor/.+", GET),
  Door("/api/device-hub/vendor/.+", GET, socket = true),
  Door("/api/device-hub/vendor/.+/webrtc/(offer|close)", setOf("POST", "OPTIONS")),
  Door("/api/device-hub/vendor/serve-(sim|emu)/api/screenshot", POST)
)

private val FORWARDED = setOf(
  "accept",
  "access-control-request-headers",
  "access-control-request-method",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "range",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-websocket-protocol"
)

private val HIDDEN = Regex("""//|\\|%2e|%2f|%5c""", RegexOption.IGNORE_CASE)

// The number changes after a cut request, see `HubListener.open`.
private val ADDRESS = Regex("""/([^/]*)/\d{1,9}(/.*)""")

/** Decides which loopback requests may reach a PC. Each other request gets no answer. */
internal class HubBridgeGate(private val secret: String, private val port: Int) {
  /** The path without the secret and the number, or null when the request is refused. */
  fun admit(method: String, target: String, headers: Map<String, String>): String? {
    val (given, path) = ADDRESS.matchEntire(target)?.destructured ?: return null
    val known = MessageDigest.isEqual(given.toByteArray(), secret.toByteArray())
    val local = headers["host"] == "127.0.0.1:$port"
    return path.takeIf { known && local && plain(it) && served(method, it, isUpgrade(headers)) }
  }

  private fun plain(path: String): Boolean {
    val route = path.substringBefore('?')
    return !HIDDEN.containsMatchIn(route) && route.split('/').none { it == "." || it == ".." }
  }

  private fun served(method: String, path: String, upgrade: Boolean) = DOORS.any {
    it.socket == upgrade && method in it.methods && it.path.matches(path.substringBefore('?'))
  }

  companion object {
    fun isUpgrade(headers: Map<String, String>) =
      headers["upgrade"].equals("websocket", ignoreCase = true)

    /** The headers for the PC. A token, a cookie, or an address with the secret is not one of them. */
    fun forwarded(headers: Map<String, String>) = headers.filterKeys { it in FORWARDED }
  }
}
