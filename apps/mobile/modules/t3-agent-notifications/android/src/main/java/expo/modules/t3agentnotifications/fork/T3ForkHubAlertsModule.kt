package expo.modules.t3agentnotifications.fork

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Gives JavaScript the public half of the alert keys. The private key never leaves native code. */
class T3ForkHubAlertsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3ForkHubAlerts")

    AsyncFunction("update") { environmentIds: List<String> ->
      val context = appContext.reactContext
      // The cause can name a key, so the error for JavaScript has a fixed text.
      val keys =
        context?.runCatching { HubAlerts.update(this, environmentIds.toSet()) }?.getOrNull()
          ?: throw CodedException("ERR_HUB_ALERTS", "The alert keys are not available.", null)
      mapOf(
        "publicKey" to keys.publicPoint.toBase64Url(),
        "authSecrets" to keys.secrets.mapValues { it.value.toBase64Url() }
      )
    }

    AsyncFunction("clear") {
      appContext.reactContext?.let { HubAlerts.clear(it) }
      Unit
    }
  }
}
