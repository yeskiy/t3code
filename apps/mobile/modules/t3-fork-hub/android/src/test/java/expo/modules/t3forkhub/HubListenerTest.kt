package expo.modules.t3forkhub

import java.io.InputStream
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HubListenerTest {
  private val workers = Executors.newCachedThreadPool()
  private val requests = LinkedBlockingQueue<HubBridgeRequest>()
  private val closed = LinkedBlockingQueue<String>()
  private val listener = HubListener(workers, requests::add, closed::add, headTimeoutMs = 400)
  private val base = URI(listener.open())
  private val port = base.port
  private val secret = base.path

  @After
  fun stop() {
    listener.dispose()
    workers.shutdownNow()
  }

  private fun client(text: String = "") = Socket("127.0.0.1", port).apply {
    soTimeout = 3_000
    getOutputStream().write(text.toByteArray(Charsets.ISO_8859_1))
  }

  private fun head(line: String, vararg headers: String) =
    (listOf("$line HTTP/1.1", "Host: 127.0.0.1:$port") + headers).joinToString("\r\n", postfix = "\r\n\r\n")

  private fun request() = requests.poll(3, TimeUnit.SECONDS)!!

  private fun Socket.endsWithoutAByte() =
    runCatching { getInputStream().read() }.let { it.getOrDefault(-1) == -1 && it.exceptionOrNull() !is SocketTimeoutException }

  private fun InputStream.text() = readBytes().toString(Charsets.ISO_8859_1)

  @Test
  fun servesOneRequestWithARange() {
    val socket = client(head("GET $secret/api/assets/t/a.mp4?v=1", "Range: bytes=1-3", "Cookie: a=b"))
    val request = request()
    assertEquals("/api/assets/t/a.mp4?v=1", request.path)
    assertEquals(mapOf("range" to "bytes=1-3"), request.headers)
    val connection = listener.find(request.id)!!
    connection.respond(206, listOf(listOf("Content-Length", "3"), listOf("Set-Cookie", "a=b")))
    connection.write("ell".toByteArray())
    connection.finish()
    listener.cut(request.id)
    val answer = socket.getInputStream().text()
    assertTrue(answer, answer.startsWith("HTTP/1.1 206 ") && answer.endsWith("\r\n\r\nell"))
    assertTrue(answer.contains("Content-Security-Policy: sandbox allow-scripts"))
    assertFalse(answer.contains("Set-Cookie") || answer.contains("chunked"))
  }

  @Test
  fun sendsABodyOfUnknownLengthInChunks() {
    val socket = client(head("GET $secret/api/voice/synthesis/audio?token=t"))
    val connection = listener.find(request().id)!!
    connection.respond(200, listOf(listOf("Content-Type", "audio/mpeg")))
    connection.write("hello".toByteArray())
    connection.finish()
    listener.cut(connection.id)
    assertTrue(socket.getInputStream().text().endsWith("\r\n\r\n5\r\nhello\r\n0\r\n\r\n"))
  }

  @Test
  fun refusesWithoutAByteAndWithoutARequest() {
    listOf(
      head("GET /api/assets/t/a.png"),
      head("GET /${"b".repeat(64)}/0/api/assets/t/a.png"),
      head("GET $secret/ws", "Upgrade: websocket"),
      "GET $secret/api/assets/t/a.png HTTP/1.1\r\nHost: evil.example\r\n\r\n",
      head("GET $secret/api/assets/t/a.png", "Host: evil.example"),
      head("POST $secret/api/attachments/upload/t", "Content-Length: 1", "Transfer-Encoding: chunked"),
      head("POST $secret/api/attachments/upload/t", "Content-Length: -1"),
      head("GET $secret/api/assets/t/a.png", *Array(40) { "A: ${"b".repeat(1_000)}" })
    ).forEach { assertTrue(it.take(80), client(it).endsWithoutAByte()) }
    assertNull(requests.poll())
  }

  @Test
  fun closesAConnectionWithASlowHead() {
    val socket = client()
    val started = System.nanoTime()
    val sender = Thread {
      runCatching { repeat(40) { socket.getOutputStream().write('G'.code); Thread.sleep(50) } }
    }.apply { start() }
    assertTrue(socket.endsWithoutAByte())
    assertTrue(System.nanoTime() - started < 1_500_000_000)
    sender.join()
  }

  @Test
  fun limitsTheNumberOfConnections() {
    val held = List(MAX_CONNECTIONS) { client(head("GET $secret/api/assets/t/$it.png")).also { request() } }
    assertTrue(client(head("GET $secret/api/assets/t/more.png")).endsWithoutAByte())
    held.first().close()
    closed.poll(3, TimeUnit.SECONDS)
    client(head("GET $secret/api/assets/t/next.png"))
    assertEquals("/api/assets/t/next.png", request().path)
  }

  @Test
  fun keepsItsAddressButServesNothingWhileThePcIsAway() {
    val running = client(head("GET $secret/api/assets/t/a.png"))
    val id = request().id
    listener.pause()
    assertTrue(running.endsWithoutAByte())
    assertEquals(id, closed.poll(3, TimeUnit.SECONDS))
    assertTrue(client(head("GET $secret/api/assets/t/a.png")).endsWithoutAByte())
    assertNull(requests.poll())
    listener.open()
    client(head("GET $secret/api/assets/t/a.png"))
    assertEquals("/api/assets/t/a.png", request().path)
  }

  @Test
  fun changesItsAddressOnlyAfterACutRequest() {
    fun serve(finish: Boolean) {
      client(head("GET $secret/api/assets/t/a.png"))
      val connection = listener.find(request().id)!!
      connection.respond(200, listOf(listOf("content-length", "0")))
      if (finish) connection.finish()
      listener.cut(connection.id)
    }
    serve(finish = true)
    assertEquals(base, URI(listener.open()))
    serve(finish = false)
    val next = listener.open()
    assertEquals(base.toString().dropLast(1) + "1", next)
    assertEquals(next, listener.open())
    listener.pause()
    assertTrue(client(head("GET $secret/api/assets/t/a.png")).endsWithoutAByte())
    assertTrue(listener.open().endsWith("/2"))
  }

  @Test
  fun tellsWhenTheClientGoesAway() {
    val socket = client(head("GET $secret/api/assets/t/a.mp4"))
    val id = request().id
    socket.close()
    assertEquals(id, closed.poll(3, TimeUnit.SECONDS))
    assertNull(listener.find(id))
  }

  @Test
  fun holdsAnUploadBackUntilItIsRead() {
    val size = 64L * 1024 * 1024
    val socket = client(head("POST $secret/api/attachments/upload/t", "Content-Length: $size"))
    val sent = java.util.concurrent.atomic.AtomicLong()
    val sender = Thread {
      runCatching {
        val block = ByteArray(64 * 1024) { 7 }
        while (sent.get() < size) {
          socket.getOutputStream().write(block)
          sent.addAndGet(block.size.toLong())
        }
      }
    }.apply { start() }
    val connection = listener.find(request().id)!!
    Thread.sleep(500)
    assertTrue("sent ${sent.get()}", sent.get() < size / 4)
    val read = generateSequence { connection.readBody() }
      .onEach { assertTrue(it.size <= CHUNK_BYTES) }.sumOf { it.size.toLong() }
    assertEquals(size, read)
    sender.join()
  }

  @Test
  fun readsAChunkedUpload() {
    client(
      head("POST $secret/api/preview-stream/upload?wsTicket=t", "Transfer-Encoding: chunked") +
        "5\r\nhello\r\n3;x=y\r\nabc\r\n0\r\n\r\n"
    )
    val connection = listener.find(request().id)!!
    val parts = generateSequence { connection.readBody()?.toString(Charsets.UTF_8) }.toList()
    assertEquals(listOf("hello", "abc"), parts)
  }

  @Test
  fun givesAnEarlyAnswerToAClientThatStillSends() {
    val socket = client(head("POST $secret/api/attachments/upload/t", "Content-Length: 5000000"))
    val connection = listener.find(request().id)!!
    val sender = Thread { runCatching { socket.getOutputStream().write(ByteArray(5_000_000)) } }
    sender.start()
    connection.respond(413, listOf(listOf("content-length", "2")))
    connection.write("no".toByteArray())
    workers.execute { connection.finish(); listener.cut(connection.id) }
    sender.join()
    socket.shutdownOutput()
    val answer = socket.getInputStream().text()
    assertTrue(answer, answer.startsWith("HTTP/1.1 413 ") && answer.endsWith("no"))
  }

  @Test
  fun carriesAWebSocketWithItsCloseCode() {
    val socket = client(
      head(
        "GET $secret/api/preview-stream/ws?wsTicket=t",
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="
      )
    )
    val request = request()
    assertTrue(request.websocket)
    val connection = listener.find(request.id)!!
    connection.upgrade("")
    val input = socket.getInputStream()
    val answer = StringBuilder()
    while (!answer.endsWith("\r\n\r\n")) answer.append(input.read().toChar())
    // The value is the example of RFC 6455, section 1.3.
    assertTrue(answer.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"))
    val mask = byteArrayOf(1, 2, 3, 4)
    fun frame(first: Int, text: String) = byteArrayOf(first.toByte(), (0x80 or text.length).toByte()) + mask +
      text.toByteArray().mapIndexed { index, byte -> (byte.toInt() xor mask[index % 4].toInt()).toByte() }
    socket.getOutputStream().write(frame(0x01, "he") + frame(0x89, "p") + frame(0x80, "llo") + frame(0x88, ""))
    val message = connection.readMessage()!!
    assertEquals("hello" to false, String(message.data) to message.binary)
    assertNull(connection.readMessage())
    connection.writeMessage(ByteArray(70_000) { 9 }, binary = true)
    connection.closeSocket(4404, "gone")
    listener.cut(connection.id)
    val sent = input.readBytes()
    val pong = byteArrayOf(0x8a.toByte(), 1, 'p'.code.toByte())
    assertArrayEquals(pong, sent.copyOf(3))
    assertArrayEquals(byteArrayOf(0x82.toByte(), 127, 0, 0, 0, 0, 0, 1, 0x11, 0x70), sent.copyOfRange(3, 13))
    assertEquals(3 + 10 + 70_000 + 8, sent.size)
    assertArrayEquals(byteArrayOf(0x88.toByte(), 6, 0x11, 0x34), sent.copyOfRange(sent.size - 8, sent.size - 4))
  }
}
