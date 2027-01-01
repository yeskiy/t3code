package expo.modules.t3agentnotifications.fork

import android.app.Notification
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.t3agentnotifications.AgentNotifications
import expo.modules.t3agentnotifications.AgentNotificationsFixture
import java.security.KeyPairGenerator
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36], manifest = Config.NONE)
class HubAlertsTest : AgentNotificationsFixture() {
  private val now get() = System.currentTimeMillis()

  @Before
  fun newKeys() {
    val aes = aesKey()
    HubAlerts.wrappingKey = { aes }
    HubAlerts.clear(context)
  }

  private fun card(
    source: String,
    status: String = "Working",
    title: String = "Thread $source",
    phase: String = "running",
    age: Long = 0
  ): Map<String, String> {
    val active = phase != "completed" && phase != "failed"
    return mapOf(
      "t3_kind" to "agent_activity",
      "device_id" to "device",
      "user_hash" to "60a4ea94a99303630c40fff23f4de5c06a8f978289a3889f31edfac3b89f85d7",
      "source" to source,
      "updated_at" to "${now - age}",
      "active" to "$active",
      "activity_chip" to "Active",
      "activity_title" to "1 active agent",
      "activity_phase" to phase,
      "activity_active_count" to if (active) "1" else "0",
      "activity_attention_count" to "0",
      "activity_body" to "$status: $title",
      "activity_line_0" to "$status\t$title\tProject",
      "activity_path" to "/threads/$source/thread",
      "activity_expires_at" to "${now + HOUR}"
    )
  }

  private fun alert(id: String, source: String = "a", title: String = "Title $id", age: Long = 0) =
    card(source, age = age).filterKeys { it != "active" && !it.startsWith("activity_") } + mapOf(
      "alert_id" to id,
      "alert_group" to "[\"$source\",\"$id\"]",
      "alert_title" to title,
      "alert_body" to "Done: Project",
      "alert_path" to "/threads/$source/thread"
    )

  private fun accept(message: Map<String, String>) =
    HubAlerts.accept(context, message.getValue("source"), message)

  private fun texts(notification: Notification) = notification.extras.run {
    listOfNotNull(
      getCharSequence(Notification.EXTRA_TITLE),
      getCharSequence(Notification.EXTRA_TEXT),
      getCharSequence(Notification.EXTRA_BIG_TEXT)
    ).joinToString("\n")
  }

  private fun alerts() = manager.activeNotifications.filter { it.tag.startsWith("t3-agent-alert") }

  private fun alertTitles() = alerts()
    .map { it.notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString() }

  private fun shownCard() = manager.activeNotifications
    .singleOrNull { it.tag == "t3-agent-activity" }?.notification?.let(::texts)

  @Test
  fun anAlertIsValidFor24Hours() {
    accept(alert("young", age = 24 * HOUR - MINUTE))
    accept(alert("old", age = 24 * HOUR + MINUTE))
    assertEquals(listOf("Title young"), alertTitles())
  }

  @Test
  fun anAlertShowsTheTimeWhenThePcSentIt() {
    fun sent(age: Long): Long {
      val message = alert("sent-$age", age = age) - "alert_group"
      accept(message)
      return message.getValue("updated_at").toLong()
    }
    val times = setOf(sent(3 * HOUR), sent(MINUTE))
    val shown = alerts().filter { "summary" !in it.tag }.map { it.notification }
    assertEquals(times, shown.map { it.`when` }.toSet())
    assertTrue(alerts().all { it.notification.extras.getBoolean(Notification.EXTRA_SHOW_WHEN) })
  }

  @Test
  fun anAlertOfAFastPcClockShowsNoFutureTime() {
    accept(alert("ahead", age = -5 * MINUTE))
    assertTrue(alerts().single().notification.`when` <= now)
  }

  @Test
  fun aCardIsValidForTenMinutes() {
    accept(card("a", age = 11 * MINUTE))
    assertNull(shownCard())
    accept(card("a", age = 9 * MINUTE))
    assertTrue(shownCard()!!.contains("Thread a"))
  }

  @Test
  fun aMessageFromTheFutureIsDropped() {
    accept(card("a", age = -11 * MINUTE) + alert("x", age = -11 * MINUTE))
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun aLateAlertShowsAndItsOldCardDoesNot() {
    accept(card("a", title = "Present"))
    accept(card("a", title = "Past") + alert("late", age = 30 * MINUTE))
    assertEquals(listOf("Title late"), alertTitles())
    assertTrue(shownCard()!!.contains("Present"))
  }

  @Test
  fun anAlertWithoutACardKeepsTheCardOfAnotherPc() {
    accept(card("b"))
    accept(alert("only", source = "a"))
    assertEquals(listOf("Title only"), alertTitles())
    assertTrue(shownCard()!!.contains("Thread b"))
  }

  @Test
  fun aFastClockOfOnePcDoesNotHideTheUpdateOfAnother() {
    accept(card("a", age = -5 * MINUTE))
    accept(card("b", title = "First b"))
    accept(card("b", title = "Second b"))
    shownCard()!!.let { assertTrue(it, it.contains("Second b") && it.contains("Thread a")) }
  }

  @Test
  fun anOlderCardOfTheSamePcNeverReplacesItsNewerOne() {
    accept(card("a", title = "New"))
    accept(card("a", title = "Old", age = 5_000))
    assertTrue(shownCard()!!.contains("New"))
    accept(card("a").filterKeys { !it.startsWith("activity_") } + ("active" to "false"))
    assertNull(shownCard())
    accept(card("a", title = "Old", age = 5_000))
    assertNull(shownCard())
  }

  @Test
  fun thePhoneClockCanGoBack() {
    context.getSharedPreferences("t3-agent-notifications", Context.MODE_PRIVATE)
      .edit().putLong("lastUpdate", now + 48 * HOUR).commit()
    accept(card("a"))
    assertTrue(shownCard()!!.contains("Thread a"))
  }

  @Test
  fun anEndedCardLeavesTheMergedCard() {
    accept(card("a") + ("activity_expires_at" to "${now - 1}"))
    accept(card("b"))
    assertFalse(shownCard()!!.contains("Thread a"))
  }

  @Test
  fun anOlderAlertOfAThreadDoesNotReplaceTheNewerOne() {
    val group = "alert_group" to "[\"a\",\"thread\"]"
    accept(alert("new") + group)
    accept(alert("old", age = MINUTE) + group)
    assertEquals(listOf("Title new"), alertTitles())
  }

  @Test
  fun aMessageStaysBesideTheLaterAlertsOfItsThreadAndLeavesTheCard() {
    val keys = HubAlerts.update(context, setOf("a"))
    val done = "alert_group" to "[\"a\",\"thread\"]"
    accept(card("a"))
    receive(keys, "a", alert("message-1") - "alert_group")
    receive(keys, "a", alert("message-2") - "alert_group")
    accept(alert("done-1") + done)
    accept(alert("done-2") + done)
    val shown = alerts().filter { "summary" !in it.tag }
      .map { it.notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString() }
    assertEquals(setOf("Title message-1", "Title message-2", "Title done-2"), shown.toSet())
    assertEquals(3, shown.size)
    assertTrue(shownCard()!!.contains("Thread a"))
  }

  @Test
  fun aRepeatedAlertShowsOnceAlsoAfterManyOthers() {
    accept(alert("again"))
    manager.cancelAll()
    accept(alert("again"))
    repeat(70) { accept(alert("other-$it") - "alert_group") }
    manager.cancelAll()
    accept(alert("again") - "alert_group")
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun aFinishedCardWithItsOwnAlertShowsOnlyTheAlert() {
    accept(card("a", phase = "running"))
    accept(card("a", "Done", phase = "completed") + alert("finished"))
    assertEquals(listOf("Title finished"), alertTitles())
    assertNull(shownCard())
  }

  @Test
  fun aTapOpensTheThreadOfThePcWithTheSchemeOfTheApp() {
    AgentNotifications.configure(context, "device", "user", "t3fork", true)
    accept(alert("tap", source = "env-b"))
    val intent = shadowOf(alerts().single().notification.contentIntent).savedIntent
    assertEquals("t3fork://threads/env-b/thread", intent.dataString)
  }

  @Test
  fun aMessageForAnotherPhoneOrUserShowsNothing() {
    accept(alert("device") + card("a") + ("device_id" to "other"))
    accept(alert("user") + card("a") + ("user_hash" to "other"))
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun aRemovedPcLosesItsCard() {
    HubAlerts.update(context, setOf("a", "b"))
    accept(card("a"))
    accept(card("b"))
    HubAlerts.update(context, setOf("b"))
    shownCard()!!.let { assertTrue(it, it.contains("Thread b") && !it.contains("Thread a")) }
    HubAlerts.update(context, emptySet())
    assertNull(shownCard())
  }

  // --- Sealed messages ---

  private fun receive(keys: HubPushKeys.Keys, secretOf: String, message: Map<String, String>) =
    HubAlerts.receive(context, sealed(keys, secretOf, JSONObject(message).toString()))

  private fun sealed(keys: HubPushKeys.Keys, secretOf: String, text: String) = mapOf(
    "t3_kind" to "hub_sealed",
    "v" to "1",
    "s" to seal(text, keys.publicPoint, keys.secrets.getValue(secretOf)).toBase64Url()
  )

  @Test
  fun aSealedMessageOfAPcShows() {
    val keys = HubAlerts.update(context, setOf("a", "b"))
    receive(keys, "b", alert("sealed", source = "b") + card("b"))
    assertEquals(listOf("Title sealed"), alertTitles())
    assertTrue(shownCard()!!.contains("Thread b"))
  }

  @Test
  fun aPcCannotNameAnotherPc() {
    val keys = HubAlerts.update(context, setOf("a", "b"))
    receive(keys, "a", alert("forged", source = "b") + card("b"))
    assertTrue(manager.activeNotifications.isEmpty())
    accept(card("a"))
    assertFalse(shownCard()!!.contains("Thread b"))
  }

  @Test
  fun aRemovedPcAndASignedOutPhoneShowNothing() {
    val keys = HubAlerts.update(context, setOf("a", "b"))
    HubAlerts.update(context, setOf("b"))
    receive(keys, "a", alert("removed"))
    HubAlerts.clear(context)
    receive(keys, "b", alert("signed-out", source = "b"))
    HubAlerts.update(context, setOf("a", "b"))
    receive(keys, "b", alert("signed-in", source = "b"))
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun aBrokenMessageIsDropped() {
    val keys = HubAlerts.update(context, setOf("a"))
    val good = sealed(keys, "a", JSONObject(alert("good")).toString())
    val text = good.getValue("s")
    listOf(
      good - "s",
      good - "v",
      good + ("v" to "2"),
      good + ("s" to ""),
      good + ("s" to "???"),
      good + ("s" to text.dropLast(3)),
      good + ("s" to text + "A".repeat(4097 - text.length)),
      sealed(keys, "a", "not json"),
      sealed(keys, "a", JSONObject(alert("number")).put("n", 1).toString()),
      sealed(keys, "a", JSONObject(alert("many") + (0..40).associate { "k$it" to "" }).toString()),
      sealed(keys, "a", JSONObject(alert("kind") + ("t3_kind" to "other")).toString()),
      sealed(keys, "a", JSONObject(alert("time") + ("updated_at" to "soon")).toString())
    ).forEach { HubAlerts.receive(context, it) }
    assertTrue(manager.activeNotifications.isEmpty())
    HubAlerts.receive(context, good)
    assertEquals(listOf("Title good"), alertTitles())
  }

  // --- Intents of Firebase ---

  private fun intent(action: String, vararg extras: Pair<String, String>) =
    Intent(action).putExtras(
      Bundle().apply { extras.forEach { (key, value) -> putString(key, value) } }
    )

  private val receiveAction = "com.google.android.c2dm.intent.RECEIVE"
  private val sealedKind = "t3_kind" to "hub_sealed"
  private val foreign = listOf(
    intent(receiveAction, "gcm.n.e" to "1", "gcm.n.title" to "x"),
    intent(receiveAction, sealedKind, "gcm.n.e" to "1", "gcm.n.title" to "x"),
    intent(receiveAction, sealedKind, "gcm.notification.e" to "1"),
    intent(receiveAction, "t3_kind" to "agent_activity"),
    intent(receiveAction),
    intent("com.google.firebase.messaging.RECEIVE_DIRECT_BOOT", "gcm.n.e" to "1")
  )
  private val own = listOf(
    intent(receiveAction, sealedKind, "s" to "x", "google.message_id" to "1"),
    intent("com.google.firebase.messaging.NEW_TOKEN", "token" to "x")
  )

  private fun markHubBuild() {
    shadowOf(context.packageManager).getInternalMutablePackageInfo(context.packageName)
      .applicationInfo!!.metaData = Bundle().apply { putBoolean("t3.fork.hub", true) }
  }

  @Test
  fun aHubBuildTakesOnlySealedMessagesAndNewTokens() {
    markHubBuild()
    foreign.forEach { assertFalse("${it.action} ${it.extras}", HubAlerts.accepts(context, it)) }
    own.forEach { assertTrue(HubAlerts.accepts(context, it)) }
  }

  @Test
  fun aBuildOfT3TakesEachMessage() =
    (foreign + own).forEach { assertTrue(HubAlerts.accepts(context, it)) }

  private fun hmac(key: ByteArray, data: ByteArray) = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(data)
  }

  /** The sending half of RFC 8291, as the PC does it. */
  private fun seal(text: String, receiver: ByteArray, auth: ByteArray): ByteArray {
    val pair = KeyPairGenerator.getInstance("EC").run {
      initialize(ECGenParameterSpec("secp256r1"))
      generateKeyPair()
    }
    val public = pair.public as ECPublicKey

    fun part(value: java.math.BigInteger) =
      value.toByteArray().let { ByteArray((32 - it.size).coerceAtLeast(0)) + it.takeLast(32) }
    val sender = byteArrayOf(4) + part(public.w.affineX) + part(public.w.affineY)
    val shared = KeyAgreement.getInstance("ECDH").run {
      init(pair.private as ECPrivateKey)
      doPhase(HubSealedBox.publicKey(receiver), true)
      generateSecret()
    }
    val salt = ByteArray(16) { it.toByte() }
    val info = "WebPush: info\u0000".toByteArray() + receiver + sender
    val secret = hmac(salt, hmac(hmac(auth, shared), info + 1.toByte()))

    fun derive(name: String, size: Int) =
      hmac(secret, "Content-Encoding: $name\u0000".toByteArray() + 1.toByte()).copyOf(size)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(
        Cipher.ENCRYPT_MODE,
        SecretKeySpec(derive("aes128gcm", 16), "AES"),
        GCMParameterSpec(128, derive("nonce", 12))
      )
    }
    return salt + byteArrayOf(0, 0, 16, 0, 65) + sender + cipher.doFinal(text.toByteArray() + 2)
  }
}
