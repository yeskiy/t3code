package expo.modules.t3agentnotifications.fork

import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Opens one RFC 8291 message of the `aes128gcm` form with a single record. */
internal object HubSealedBox {
  private const val HEADER = 16 + 4 + 1 + 65
  private const val RECORD = 4096
  private const val TAG = 16

  private val curve: ECParameterSpec by lazy {
    KeyPairGenerator.getInstance("EC").run {
      initialize(ECGenParameterSpec("secp256r1"))
      (generateKeyPair().public as ECPublicKey).params
    }
  }

  fun privateKey(scalar: ByteArray): ECPrivateKey = KeyFactory.getInstance("EC")
    .generatePrivate(ECPrivateKeySpec(BigInteger(1, scalar), curve)) as ECPrivateKey

  fun open(
    body: ByteArray,
    privateKey: ECPrivateKey,
    publicPoint: ByteArray,
    authSecret: ByteArray
  ): ByteArray? {
    val wellFormed = body.size > HEADER + TAG && body.size <= HEADER + RECORD &&
      ByteBuffer.wrap(body, 16, 4).int == RECORD && body[20].toInt() == 65
    return if (!wellFormed) {
      null
    } else {
      try {
        decrypt(body, privateKey, publicPoint, authSecret)
      } catch (_: GeneralSecurityException) {
        null
      }
    }
  }

  private fun decrypt(
    body: ByteArray,
    key: ECPrivateKey,
    publicPoint: ByteArray,
    auth: ByteArray
  ): ByteArray? {
    val salt = body.copyOfRange(0, 16)
    val sender = body.copyOfRange(21, HEADER)
    val shared = KeyAgreement.getInstance("ECDH").run {
      init(key)
      doPhase(publicKey(sender) ?: return null, true)
      generateSecret()
    }
    val ikm = hkdf(shared, auth, "WebPush: info\u0000".toByteArray() + publicPoint + sender, 32)
    val aesKey = hkdf(ikm, salt, "Content-Encoding: aes128gcm\u0000".toByteArray(), 16)
    val nonce = hkdf(ikm, salt, "Content-Encoding: nonce\u0000".toByteArray(), 12)
    val clear = Cipher.getInstance("AES/GCM/NoPadding").run {
      init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(aesKey, "AES"),
        GCMParameterSpec(TAG * 8, nonce)
      )
      doFinal(body, HEADER, body.size - HEADER)
    }
    // The last record ends with 2, then optional zero bytes.
    val end = clear.indexOfLast { it.toInt() != 0 }
    return if (end >= 0 && clear[end].toInt() == 2) clear.copyOf(end) else null
  }

  fun publicKey(point: ByteArray): ECPublicKey? {
    val x = BigInteger(1, point.copyOfRange(1, 33))
    val y = BigInteger(1, point.copyOfRange(33, 65))
    val prime = (curve.curve.field as ECFieldFp).p
    val onCurve = point[0].toInt() == 4 && x < prime && y < prime &&
      (y * y - (x * x * x + curve.curve.a * x + curve.curve.b)).mod(prime).signum() == 0
    return if (!onCurve) {
      null
    } else {
      KeyFactory.getInstance("EC")
        .generatePublic(ECPublicKeySpec(ECPoint(x, y), curve)) as ECPublicKey
    }
  }

  private fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(data)
  }

  private fun hkdf(input: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray =
    hmac(hmac(salt, input), info + 1.toByte()).copyOf(length)
}
