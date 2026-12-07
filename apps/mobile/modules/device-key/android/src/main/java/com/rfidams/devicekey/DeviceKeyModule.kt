package com.rfidams.devicekey

import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/** The handheld's own signing key (HANDHELD-API.md section 1). EC P-256 in the Android Keystore; the private key never leaves it. */
class DeviceKeyModule : Module() {
  private fun store(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun pem(der: ByteArray): String {
    val body = Base64.encodeToString(der, Base64.NO_WRAP).chunked(64).joinToString("\n")
    return "-----BEGIN PUBLIC KEY-----\n$body\n-----END PUBLIC KEY-----"
  }

  override fun definition() = ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("generate") { alias: String ->
      val ks = store()
      if (ks.containsAlias(alias)) ks.deleteEntry(alias)
      val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
      gen.initialize(
        KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
          .build()
      )
      val pair = gen.generateKeyPair()
      val info = KeyFactory.getInstance(pair.private.algorithm, "AndroidKeyStore").getKeySpec(pair.private, KeyInfo::class.java)
      mapOf("publicKeyPem" to pem(pair.public.encoded), "hardwareBacked" to info.isInsideSecureHardware)
    }

    AsyncFunction("exists") { alias: String -> store().containsAlias(alias) }

    // Signs the UTF-8 text and returns the DER ECDSA signature in base64
    AsyncFunction("sign") { alias: String, message: String ->
      val key = store().getKey(alias, null) as? PrivateKey ?: throw IllegalStateException("The device key is missing.")
      val sig = Signature.getInstance("SHA256withECDSA")
      sig.initSign(key)
      sig.update(message.toByteArray(Charsets.UTF_8))
      Base64.encodeToString(sig.sign(), Base64.NO_WRAP)
    }

    AsyncFunction("remove") { alias: String ->
      val ks = store()
      if (ks.containsAlias(alias)) ks.deleteEntry(alias)
    }

    // Facts for the S-01 safety check. The app decides what to do with them using the company's rules.
    AsyncFunction("integrity") {
      val ctx = appContext.reactContext ?: throw IllegalStateException("No context")
      val debuggable = (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
      val suPaths = listOf("/system/bin/su", "/system/xbin/su", "/sbin/su", "/system/app/Superuser.apk", "/su/bin/su")
      val rooted = suPaths.any { File(it).exists() } || (Build.TAGS?.contains("test-keys") == true)
      val certs = if (Build.VERSION.SDK_INT >= 28) {
        val info = ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        info.signingInfo?.apkContentsSigners?.toList().orEmpty()
      } else {
        @Suppress("DEPRECATION")
        ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNATURES).signatures?.toList().orEmpty()
      }
      val sha = certs.firstOrNull()?.let { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { b -> "%02x".format(b) } }
      mapOf("rooted" to rooted, "debuggable" to debuggable, "signingCertSha256" to sha, "osVersion" to "Android ${Build.VERSION.RELEASE}", "model" to Build.MODEL)
    }
  }
}
