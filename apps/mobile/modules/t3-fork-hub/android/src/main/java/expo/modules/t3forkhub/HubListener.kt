package expo.modules.t3forkhub

import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor

/** A PC accepts 64 streams of one phone. The rest stays free for the T3 API of the app. */
internal const val MAX_CONNECTIONS = 48
private const val HEAD_TIMEOUT_MS = 10_000L

internal class HubBridgeRequest(
  val id: String,
  val method: String,
  val path: String,
  val headers: Map<String, String>,
  val websocket: Boolean
)

/**
 * The loopback server of one PC. It keeps its port and its secret until the app ends, so that each
 * address stays valid after a reconnect, and no other app can take the port.
 */
internal class HubListener(
  private val workers: Executor,
  private val onRequest: (HubBridgeRequest) -> Unit,
  private val onClosed: (String) -> Unit,
  private val headTimeoutMs: Long = HEAD_TIMEOUT_MS
) {
  private val server = ServerSocket(0, MAX_CONNECTIONS, InetAddress.getByName("127.0.0.1"))
  private val secret = ByteArray(32).also(SecureRandom()::nextBytes)
    .joinToString("") { "%02x".format(it) }
  private val gate = HubBridgeGate(secret, server.localPort)
  private val connections = ConcurrentHashMap<String, HubConnection>()
  private var open = false
  private var cut = false
  private var round = 0
  val host = "127.0.0.1:${server.localPort}"

  init {
    Thread({
      while (!server.isClosed) runCatching { accept(server.accept()) }
    }, "t3-fork-hub-accept").apply { isDaemon = true }.start()
  }

  fun find(id: String): HubConnection? = connections[id]

  /**
   * Starts to serve the PC and gives the start of its addresses. A view does not load a failed
   * address again, so the address changes when a request was cut since the last call.
   */
  fun open(): String = synchronized(connections) {
    open = true
    if (cut) round += 1
    cut = false
    "http://$host/$secret/$round"
  }

  /** Refuses each new request and ends the running ones, until the PC connects again. */
  fun pause() {
    synchronized(connections) { open = false }
    connections.keys.toList().forEach(::cut)
  }

  /** Ends a request that JavaScript finished, or could not finish. */
  fun cut(id: String) {
    if (connections[id]?.complete == false) synchronized(connections) { cut = true }
    close(id)
  }

  fun dispose() {
    runCatching { server.close() }
    pause()
  }

  private fun close(id: String) {
    val connection = connections.remove(id) ?: return
    connection.close()
    onClosed(id)
  }

  private fun accept(socket: Socket) {
    val connection = HubConnection(socket)
    val admitted = synchronized(connections) {
      if (!open) cut = true
      (open && connections.size < MAX_CONNECTIONS).also { if (it) connections[connection.id] = connection }
    }
    if (!admitted) return connection.close()
    workers.execute { runCatching { serve(connection) }.onFailure { close(connection.id) } }
  }

  private fun serve(connection: HubConnection) {
    val head = connection.readHead(headTimeoutMs)
    val path = gate.admit(head.method, head.target, head.headers) ?: return close(connection.id)
    val websocket = HubBridgeGate.isUpgrade(head.headers)
    val headers = HubBridgeGate.forwarded(head.headers)
    onRequest(HubBridgeRequest(connection.id, head.method, path, headers, websocket))
    if (websocket || head.hasBody) return
    connection.awaitEnd()
    close(connection.id)
  }
}
