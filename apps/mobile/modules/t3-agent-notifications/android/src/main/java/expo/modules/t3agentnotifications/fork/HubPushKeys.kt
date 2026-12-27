package expo.modules.t3agentnotifications.fork

import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.math.BigInteger
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.ProviderException
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONException
import org.json.JSONObject

private const val ALIAS = "t3-fork-hub-push"
private const val BASE64_URL = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

internal fun ByteArray.toBase64Url(): String = Base64.encodeToString(this, BASE64_URL)

/** Throws `IllegalArgumentException` for another text. */
internal fun String.fromBase64Url(): ByteArray = Base64.decode(this, BASE64_URL)

/** The key needs no unlock, because an alert arrives while the screen is locked. */
internal fun keystoreKey(): SecretKey {
  val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  return (store.getKey(ALIAS, null) as? SecretKey)
    ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(
          ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build()
      )
      generateKey()
    }
}

/** One key pair of the phone and one secret for each PC, encrypted with `wrappingKey`. */
internal class HubPushKeys(
  private val prefs: SharedPreferences,
  private val wrappingKey: () -> SecretKey
) {
  class Keys(val scalar: ByteArray, val publicPoint: ByteArray, val secrets: Map<String, ByteArray>)

  /** Keeps the secret of each PC in `sources`, adds missing ones, and drops the others. */
  fun update(sources: Set<String>): Keys {
    val saved = load()
    val (scalar, point) = saved?.let { it.scalar to it.publicPoint } ?: newPair()
    val secrets = sources.associateWith { saved?.secrets?.get(it) ?: newSecret() }
    return Keys(scalar, point, secrets).also {
      if (saved?.secrets?.keys != sources) save(it)
    }
  }

  /** Gives null when there is no value, or when the phone cannot open it. */
  fun load(): Keys? {
    val stored = prefs.getString(VALUE, null) ?: return null
    return try {
      parse(decrypt(stored.fromBase64Url()))
    } catch (_: GeneralSecurityException) {
      null
    } catch (_: ProviderException) {
      null
    } catch (_: IllegalArgumentException) {
      null
    } catch (_: JSONException) {
      null
    }
  }

  fun delete() {
    prefs.edit().remove(VALUE).commit()
  }

  private fun save(keys: Keys) {
    val secrets = JSONObject(keys.secrets.mapValues { it.value.toBase64Url() })
    val text = JSONObject()
      .put("scalar", keys.scalar.toBase64Url())
      .put("point", keys.publicPoint.toBase64Url())
      .put("secrets", secrets)
      .toString()
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, wrappingKey()) }
    val sealed = cipher.iv + cipher.doFinal(text.toByteArray())
    // The PC gets the public key next, so the private key must be on the disk before.
    check(prefs.edit().putString(VALUE, sealed.toBase64Url()).commit())
  }

  private fun decrypt(sealed: ByteArray): String {
    require(sealed.size > IV)
    return Cipher.getInstance(CIPHER).run {
      init(Cipher.DECRYPT_MODE, wrappingKey(), GCMParameterSpec(128, sealed, 0, IV))
      doFinal(sealed, IV, sealed.size - IV).toString(Charsets.UTF_8)
    }
  }

  private fun parse(text: String): Keys = JSONObject(text).run {
    val secrets = getJSONObject("secrets")
    Keys(
      getString("scalar").fromBase64Url(),
      getString("point").fromBase64Url(),
      secrets.keys().asSequence().associateWith { secrets.getString(it).fromBase64Url() }
    )
  }

  private fun newSecret() = ByteArray(16).also { SecureRandom().nextBytes(it) }

  private fun newPair(): Pair<ByteArray, ByteArray> {
    val pair = KeyPairGenerator.getInstance("EC").run {
      initialize(ECGenParameterSpec("secp256r1"))
      generateKeyPair()
    }
    val point = (pair.public as ECPublicKey).w
    return field((pair.private as ECPrivateKey).s) to
      byteArrayOf(4) + field(point.affineX) + field(point.affineY)
  }

  /** Exactly 32 bytes. `toByteArray` adds a sign byte or drops leading zeros. */
  private fun field(value: BigInteger): ByteArray =
    value.toByteArray().let { ByteArray((32 - it.size).coerceAtLeast(0)) + it.takeLast(32) }

  private companion object {
    const val VALUE = "keys"
    const val CIPHER = "AES/GCM/NoPadding"
    const val IV = 12
  }
}
