package expo.modules.t3forkhub

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher

/** Gives native media loaders a loopback address of a PC. JavaScript carries the bytes to the hub. */
class T3ForkHubModule : Module() {
  // Each listener limits its connections, and a connection uses at most two of these threads.
  private val workers = Executors.newCachedThreadPool()

  // Another module can block the shared Expo thread while its player waits for this module.
  private val scope = CoroutineScope(workers.asCoroutineDispatcher())
  private val listeners = ConcurrentHashMap<String, HubListener>()

  private fun listener(route: String) = listeners.getOrPut(route) {
    HubListener(
      workers,
      onRequest = {
        sendEvent(
          "request",
          mapOf(
            "id" to it.id,
            "route" to route,
            "method" to it.method,
            "path" to it.path,
            "headers" to it.headers.map { (name, value) -> listOf(name, value) },
            "websocket" to it.websocket
          )
        )
      },
      onClosed = { sendEvent("closed", mapOf("id" to it)) }
    )
  }.also {
    // The preview tunnel sends the loopback traffic of each web view to a PC, except for these hosts.
    System.setProperty("t3.fork.hub.hosts", listeners.values.joinToString(" ") { it.host })
  }

  private fun connection(id: String) =
    checkNotNull(listeners.values.firstNotNullOfOrNull { it.find(id) })

  /** The cause can hold an address, so the error for JavaScript has a fixed text. */
  private fun <T> guard(task: () -> T): T = runCatching(task)
    .getOrElse { throw CodedException("ERR_HUB_BRIDGE", "The local hub connection ended.", null) }

  override fun definition() = ModuleDefinition {
    Name("T3ForkHub")
    Events("request", "closed")

    AsyncFunction("open") { route: String ->
      guard { synchronized(listeners) { listener(route) }.open() }
    }.runOnQueue(scope)
    Function("pause") { route: String -> listeners[route]?.pause() }

    AsyncFunction("read") { id: String -> guard { connection(id).readBody() } }.runOnQueue(scope)
    AsyncFunction("respond") { id: String, status: Int, headers: List<List<String>> ->
      guard { connection(id).respond(status, headers) }
    }.runOnQueue(scope)
    AsyncFunction("write") { id: String, bytes: ByteArray ->
      guard { connection(id).write(bytes) }
    }.runOnQueue(scope)
    AsyncFunction("finish") { id: String -> guard { connection(id).finish() } }.runOnQueue(scope)
    Function("close") { id: String -> listeners.values.forEach { it.cut(id) } }

    AsyncFunction("upgrade") { id: String, protocol: String ->
      guard { connection(id).upgrade(protocol) }
    }.runOnQueue(scope)
    AsyncFunction("readSocket") { id: String ->
      guard { connection(id).readMessage()?.let { mapOf("data" to it.data, "binary" to it.binary) } }
    }.runOnQueue(scope)
    AsyncFunction("writeSocket") { id: String, bytes: ByteArray, binary: Boolean ->
      guard { connection(id).writeMessage(bytes, binary) }
    }.runOnQueue(scope)
    AsyncFunction("closeSocket") { id: String, code: Int, reason: String ->
      guard { connection(id).closeSocket(code, reason) }
    }.runOnQueue(scope)

    OnDestroy {
      listeners.values.forEach { it.dispose() }
      workers.shutdownNow()
    }
  }
}
