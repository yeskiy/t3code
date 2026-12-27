package expo.modules.t3agentnotifications.fork

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import expo.modules.t3agentnotifications.AgentNotifications
import javax.crypto.SecretKey
import org.json.JSONException
import org.json.JSONObject

private typealias Message = Map<String, String>

/** Opens the sealed messages of the PCs and gives them to T3's notification code. No line logs. */
internal object HubAlerts {
  private const val STORE = "t3-fork-hub"
  private const val T3_STORE = "t3-agent-notifications"
  private const val CARD = "card:"
  private const val SEEN = "seen"
  private const val MAX_SEALED = 4096
  private const val MAX_KEYS = 40
  private const val MAX_SEEN = 500
  private const val CARD_AGE = 10 * 60 * 1000L
  private const val ALERT_AGE = 24 * 60 * 60 * 1000L
  private const val CLOCK_AHEAD = 10 * 60 * 1000L
  private const val RECEIVE = "com.google.android.c2dm.intent.RECEIVE"
  private const val NEW_TOKEN = "com.google.firebase.messaging.NEW_TOKEN"

  /** Tests replace it, because Robolectric has no Android Keystore. */
  var wrappingKey: () -> SecretKey = ::keystoreKey

  private fun prefs(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  private fun keys(context: Context) = HubPushKeys(prefs(context), wrappingKey)

  /** The hub and Google can write a clear message, so a hub build takes only a sealed one. */
  fun accepts(context: Context, intent: Intent): Boolean {
    val info = context.packageManager
      .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
    if (info.metaData?.getBoolean("t3.fork.hub") != true) return true
    val extras = intent.extras?.keySet().orEmpty()
    val sealed = intent.action == RECEIVE && intent.getStringExtra("t3_kind") == "hub_sealed"
    val hasText = extras.any { it.startsWith("gcm.n.") || it.startsWith("gcm.notification.") }
    return intent.action == NEW_TOKEN || (sealed && !hasText)
  }

  private fun sealedBody(data: Message): ByteArray? = try {
    data["s"]?.takeIf { data["v"] == "1" && it.length <= MAX_SEALED }?.fromBase64Url()
  } catch (_: IllegalArgumentException) {
    null
  }

  /** The secret that opens the message names the PC, not the text of the message. */
  @Synchronized
  fun receive(context: Context, data: Message) {
    val body = sealedBody(data) ?: return
    val keys = keys(context).load() ?: return
    val key = HubSealedBox.privateKey(keys.scalar)
    keys.secrets.firstNotNullOfOrNull { (source, secret) ->
      HubSealedBox.open(body, key, keys.publicPoint, secret)?.let { source to it }
    }?.let { (source, text) ->
      decode(text.toString(Charsets.UTF_8))?.let { accept(context, source, it) }
    }
  }

  @Synchronized
  fun accept(
    context: Context,
    source: String,
    message: Message,
    now: Long = System.currentTimeMillis()
  ) {
    val sentAt = message["updated_at"]?.toLongOrNull() ?: return
    val age = now - sentAt
    if (message["source"] != source || message["t3_kind"] != "agent_activity" ||
      age < -CLOCK_AHEAD
    ) {
      return
    }
    val prefs = prefs(context)
    val seen = seen(prefs, now)
    val alertId = message["alert_id"]?.takeIf { age <= ALERT_AGE && it !in seen }
    val cards = cards(prefs, now)
    val newCard = "active" in message && age <= CARD_AGE && sentAt >= sentAt(cards[source])
    val alert = if (alertId == null) {
      emptyMap()
    } else {
      message.filterKeys { it.startsWith("alert_") } + ("alert_updated_at" to "$sentAt")
    }
    val card = message.filterKeys { !it.startsWith("alert_") }
    if (newCard) {
      saveCards(prefs, cards + (source to card))
      show(context, card, cards + (source to card), alert, now)
    } else if (alertId != null) {
      show(context, card, null, alert, now)
    }
    // Only a shown alert counts as seen, so a stop in between repeats it.
    if (alertId != null) {
      val lines = (seen + (alertId to sentAt)).entries.toList().takeLast(MAX_SEEN)
      prefs.edit().putString(SEEN, lines.joinToString("\n") { "${it.value}\t${it.key}" }).apply()
    }
  }

  /** Gives the keys for the registrations. A PC that left the list loses its secret and its card. */
  @Synchronized
  fun update(context: Context, sources: Set<String>): HubPushKeys.Keys {
    val keys = keys(context).update(sources)
    val now = System.currentTimeMillis()
    val prefs = prefs(context)
    val (kept, removed) = cards(prefs, now).entries.partition { it.key in sources }
    if (removed.isNotEmpty()) {
      val cards = kept.associate { it.toPair() }
      saveCards(prefs, cards)
      show(context, removed.first().value, cards, emptyMap(), now)
    }
    return keys
  }

  @Synchronized
  fun clear(context: Context) {
    keys(context).delete()
    prefs(context).edit().clear().commit()
  }

  /** `cards` is null when the card on the screen must stay as it is. */
  private fun show(
    context: Context,
    message: Message,
    cards: Map<String, Message>?,
    alert: Message,
    now: Long
  ) {
    val card = cards?.let { mergeCards(it.values.filter { card -> isLive(card, now) }) }
    // T3 orders all cards by one time. This code already ordered them for each PC.
    val t3 = context.getSharedPreferences(T3_STORE, Context.MODE_PRIVATE)
    if (t3.getLong("lastUpdate", 0) > now) t3.edit().putLong("lastUpdate", now).apply()
    AgentNotifications.receive(
      context,
      message.filterKeys { it != "active" && !it.startsWith("activity_") } +
        card.orEmpty() + alert + ("updated_at" to "$now")
    )
  }

  private fun sentAt(card: Message?) = card?.get("updated_at")?.toLongOrNull() ?: Long.MIN_VALUE

  private fun isLive(card: Message, now: Long) =
    (card["activity_expires_at"]?.toLongOrNull() ?: 0) > now

  /** An ended card stays for its time, so an older message of the same PC cannot replace it. */
  private fun cards(prefs: SharedPreferences, now: Long): Map<String, Message> =
    prefs.all.filterKeys { it.startsWith(CARD) }
      .mapNotNull { (key, text) ->
        (text as? String)?.let(::decode)?.let { key.removePrefix(CARD) to it }
      }
      .toMap()
      .filterValues { isLive(it, now) || now - sentAt(it) in -CLOCK_AHEAD..CARD_AGE }

  private fun saveCards(prefs: SharedPreferences, cards: Map<String, Message>) {
    val edit = prefs.edit()
    prefs.all.keys.filter { it.startsWith(CARD) }.forEach(edit::remove)
    cards.forEach { (source, card) -> edit.putString("$CARD$source", JSONObject(card).toString()) }
    edit.apply()
  }

  /** The alerts of the last 24 hours. An older one is too old to show again. */
  private fun seen(prefs: SharedPreferences, now: Long): Map<String, Long> =
    prefs.getString(SEEN, null)?.lines().orEmpty()
      .mapNotNull { line ->
        val (time, id) = line.split('\t', limit = 2).takeIf { it.size == 2 }
          ?: return@mapNotNull null
        time.toLongOrNull()?.let { id to it }
      }
      .toMap()
      .filterValues { now - it <= ALERT_AGE }

  fun decode(text: String): Message? = try {
    val json = JSONObject(text)
    val fields = json.keys().asSequence().associateWith { json.get(it) as? String }
    fields.takeIf { it.size <= MAX_KEYS && null !in it.values }?.mapValues { it.value!! }
  } catch (_: JSONException) {
    null
  }
}
