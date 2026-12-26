// Adapted from njzydark/t3code (MIT), T3RelayBridgeModule.kt. See packages/fork-hub-transport/NOTICE.md.
package expo.modules.t3forkhub

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.SequenceInputStream
import java.net.Socket
import java.util.UUID
import okio.ByteString.Companion.encodeUtf8

internal const val CHUNK_BYTES = 60 * 1024
private const val MAX_HEAD_BYTES = 32 * 1024
private const val MAX_MESSAGE_BYTES = 16 * 1024 * 1024
private const val BODY_TIMEOUT_MS = 120_000
private const val DRAIN_TIMEOUT_MS = 5_000L
private const val SOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// A page from a PC gets no origin, so it cannot share cookies or storage with a page of another PC.
private const val PAGE_POLICY = "sandbox allow-scripts allow-forms allow-popups allow-downloads"

private val OWN_RESPONSE_HEADERS =
  setOf("connection", "keep-alive", "set-cookie", "transfer-encoding", "upgrade")
private val NO_BODY = setOf(204, 205, 304)

internal class HubRequestHead(
  val method: String,
  val target: String,
  val headers: Map<String, String>
) {
  val hasBody = headers.containsKey("transfer-encoding") ||
    (headers["content-length"] ?: "0") != "0"
}

internal class HubMessage(val data: ByteArray, val binary: Boolean)

/** One loopback connection. It carries one request or one WebSocket, and then it closes. */
internal class HubConnection(private val socket: Socket) {
  val id: String = UUID.randomUUID().toString()
  private var input: InputStream = socket.getInputStream()
  private val output = socket.getOutputStream()
  private var head: HubRequestHead? = null
  private var bodyLeft = 0L
  private var chunkedRequest = false
  private var chunkedResponse = false

  /** The client has all that it asked for. */
  @Volatile var complete = false
    private set

  fun close() {
    runCatching { socket.close() }
  }

  /** Reads the request line and the headers. The whole head must arrive before the time limit. */
  fun readHead(timeoutMs: Long): HubRequestHead {
    val bytes = ByteArray(MAX_HEAD_BYTES)
    val deadline = System.nanoTime() + timeoutMs * 1_000_000
    var size = 0
    var end = -1
    while (end < 0) {
      socket.soTimeout = ((deadline - System.nanoTime()) / 1_000_000).toInt()
      check(socket.soTimeout > 0 && size < bytes.size) { "Invalid request head." }
      val count = input.read(bytes, size, bytes.size - size)
      check(count > 0) { "The connection ended." }
      end = endOfHead(bytes, maxOf(0, size - 3), size + count)
      size += count
    }
    input = SequenceInputStream(ByteArrayInputStream(bytes, end, size - end), input)
    socket.soTimeout = BODY_TIMEOUT_MS
    return parseHead(String(bytes, 0, end - 4, Charsets.ISO_8859_1)).also(::prepareBody)
  }

  private fun endOfHead(bytes: ByteArray, from: Int, size: Int) =
    (from..size - 4).firstOrNull {
      bytes[it] == CR && bytes[it + 1] == LF && bytes[it + 2] == CR && bytes[it + 3] == LF
    }?.plus(4) ?: -1

  private fun parseHead(text: String): HubRequestHead {
    val lines = text.split("\r\n")
    val first = lines[0].split(' ')
    check(first.size == 3 && first[2] == "HTTP/1.1") { "Invalid request line." }
    val headers = lines.drop(1).map { line ->
      val name = line.substringBefore(':', "")
      val value = line.substringAfter(':').trim()
      check(NAME.matches(name) && value.none { it < ' ' && it != '\t' }) { "Invalid header." }
      name.lowercase() to value
    }.groupBy({ it.first }, { it.second }).mapValues { it.value.joinToString(", ") }
    return HubRequestHead(first[0], first[1], headers)
  }

  private fun prepareBody(request: HubRequestHead) {
    val length = request.headers["content-length"]
    val encoding = request.headers["transfer-encoding"]
    check(length == null || encoding == null) { "Two body lengths." }
    check(encoding == null || encoding.equals("chunked", ignoreCase = true)) { "Invalid encoding." }
    head = request
    chunkedRequest = encoding != null
    bodyLeft = length?.let { requireNotNull(it.toLongOrNull()?.takeIf { size -> size >= 0 }) } ?: 0
  }

  /** Waits until the client goes away. A client of this bridge sends one request only. */
  fun awaitEnd() {
    socket.soTimeout = 0
    val ignored = ByteArray(1024)
    while (input.read(ignored) >= 0) Unit
  }

  /** The next part of the request body, or null at its end. The client waits until it is read. */
  fun readBody(): ByteArray? {
    if (chunkedRequest && bodyLeft == 0L) {
      bodyLeft = line().substringBefore(';').trim().toLong(16)
      check(bodyLeft >= 0) { "Invalid chunk." }
      if (bodyLeft == 0L) {
        while (line().isNotEmpty()) Unit
        chunkedRequest = false
      }
    }
    if (bodyLeft == 0L) return null
    val bytes = take(minOf(bodyLeft, CHUNK_BYTES.toLong()).toInt())
    bodyLeft -= bytes.size
    if (chunkedRequest && bodyLeft == 0L) check(line().isEmpty()) { "Invalid chunk." }
    return bytes
  }

  fun respond(status: Int, headers: List<List<String>>) {
    check(status in 200..599) { "Invalid status." }
    val withBody = head?.method != "HEAD" && status !in NO_BODY
    chunkedResponse = withBody && headers.none { it[0].equals("content-length", ignoreCase = true) }
    val lines = headers
      .filter { it[0].lowercase() !in OWN_RESPONSE_HEADERS }
      .map { (name, value) -> headerLine(name, value) }
    val own = listOfNotNull(
      "Connection: close",
      "Content-Security-Policy: $PAGE_POLICY",
      "Transfer-Encoding: chunked".takeIf { chunkedResponse }
    )
    send(headBytes(listOf("HTTP/1.1 $status Hub") + lines + own))
  }

  fun write(bytes: ByteArray) {
    if (bytes.isEmpty()) return
    if (!chunkedResponse) return send(bytes)
    send("${bytes.size.toString(16)}\r\n".toByteArray() + bytes + CRLF)
  }

  /** Ends the answer. A client that still sends its body must read the answer before the close. */
  fun finish() {
    if (chunkedResponse) send("0\r\n\r\n".toByteArray())
    complete = true
    if (bodyLeft == 0L && !chunkedRequest) return
    socket.shutdownOutput()
    val deadline = System.nanoTime() + DRAIN_TIMEOUT_MS * 1_000_000
    socket.soTimeout = DRAIN_TIMEOUT_MS.toInt()
    val ignored = ByteArray(CHUNK_BYTES)
    runCatching { while (System.nanoTime() < deadline && input.read(ignored) >= 0) Unit }
  }

  fun upgrade(protocol: String) {
    val headers = head?.headers.orEmpty()
    val key = headers["sec-websocket-key"]
    check(key != null && headers["sec-websocket-version"] == "13") { "Invalid upgrade." }
    socket.soTimeout = 0
    complete = true
    send(
      headBytes(
        listOfNotNull(
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Accept: ${(key + SOCKET_GUID).encodeUtf8().sha1().base64()}",
          headerLine("Sec-WebSocket-Protocol", protocol).takeIf { protocol.isNotEmpty() }
        )
      )
    )
  }

  /** The next message of the client, or null when it closes the WebSocket. */
  fun readMessage(): HubMessage? {
    val message = ByteArrayOutputStream()
    var type = 0
    while (true) {
      val (first, second) = take(2).map { it.toInt() and 0xff }
      val opcode = first and 0x0f
      check(first and 0x70 == 0 && second and 0x80 != 0) { "Invalid WebSocket frame." }
      val length = frameLength(second and 0x7f)
      check(length + message.size() <= MAX_MESSAGE_BYTES) { "The WebSocket message is too large." }
      val mask = take(4)
      val bytes = take(length.toInt())
      bytes.indices.forEach { bytes[it] = (bytes[it].toInt() xor mask[it % 4].toInt()).toByte() }
      if (opcode >= CLOSE) {
        check(first and 0x80 != 0 && length < 126) { "Invalid WebSocket frame." }
        if (opcode == CLOSE) return null
        if (opcode == PING) sendFrame(PONG, bytes)
        continue
      }
      check((opcode == 0) == (type != 0) && opcode <= BINARY) { "Invalid WebSocket frame." }
      if (opcode != 0) type = opcode
      message.write(bytes)
      if (first and 0x80 != 0) return HubMessage(message.toByteArray(), type == BINARY)
    }
  }

  private fun frameLength(short: Int): Long {
    if (short < 126) return short.toLong()
    val length = take(if (short == 126) 2 else 8).fold(0L) { sum, byte ->
      (sum shl 8) or (byte.toLong() and 0xff)
    }
    check(length in 0..MAX_MESSAGE_BYTES) { "The WebSocket message is too large." }
    return length
  }

  fun writeMessage(bytes: ByteArray, binary: Boolean) = sendFrame(if (binary) BINARY else TEXT, bytes)

  /** Tells the page why the socket closed. A code that means a lost connection sends nothing. */
  fun closeSocket(code: Int, reason: String) {
    if (code !in 1000..4999 || code in LOCAL_CLOSE_CODES) return
    sendFrame(CLOSE, byteArrayOf((code shr 8).toByte(), code.toByte()) + reason.toByteArray().take(123))
  }

  private fun sendFrame(opcode: Int, bytes: ByteArray) {
    val frame = ByteArrayOutputStream(bytes.size + 10)
    frame.write(0x80 or opcode)
    when {
      bytes.size < 126 -> frame.write(bytes.size)
      bytes.size <= 0xffff -> {
        frame.write(126)
        (8 downTo 0 step 8).forEach { frame.write(bytes.size shr it) }
      }
      else -> {
        frame.write(127)
        (56 downTo 0 step 8).forEach { frame.write((bytes.size.toLong() shr it).toInt()) }
      }
    }
    frame.write(bytes)
    send(frame.toByteArray())
  }

  private fun send(bytes: ByteArray) = synchronized(output) {
    output.write(bytes)
    output.flush()
  }

  private fun headerLine(name: String, value: String): String {
    check(NAME.matches(name) && value.none { it == '\r' || it == '\n' }) { "Invalid header." }
    return "$name: $value"
  }

  private fun headBytes(lines: List<String>) =
    lines.joinToString("\r\n", postfix = "\r\n\r\n").toByteArray(Charsets.ISO_8859_1)

  private fun take(length: Int): ByteArray {
    val bytes = ByteArray(length)
    var offset = 0
    while (offset < length) {
      val count = input.read(bytes, offset, length - offset)
      if (count < 0) throw IOException("The connection ended.")
      offset += count
    }
    return bytes
  }

  private fun line(): String {
    val text = StringBuilder()
    while (!text.endsWith("\r\n")) {
      check(text.length < 1024) { "Invalid line." }
      text.append(take(1)[0].toInt().toChar())
    }
    return text.dropLast(2).toString()
  }

  private companion object {
    const val CR = 13.toByte()
    const val LF = 10.toByte()
    val CRLF = byteArrayOf(CR, LF)
    val NAME = Regex("[A-Za-z0-9!#$%&'*+.^_`|~-]+")
    const val TEXT = 1
    const val BINARY = 2
    const val CLOSE = 8
    const val PING = 9
    const val PONG = 10
    val LOCAL_CLOSE_CODES = setOf(1004, 1005, 1006, 1015)
  }
}
