import ExpoModulesCore
import Security
import UIKit

/// The test-device signing key. EC P-256 in the Keychain (Secure Enclave on a real iPhone); the private key never leaves it.
/// iOS is only for testing the app; the server treats it as a test device.
public class DeviceKeyModule: Module {
  // Fixed ASN.1 header that turns a raw P-256 public point into a SubjectPublicKeyInfo
  private let spkiHeader: [UInt8] = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
                                     0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00]

  private func tag(_ alias: String) -> Data { Data("com.rfidams.devicekey.\(alias)".utf8) }

  private func privateKey(_ alias: String) -> SecKey? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(alias),
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef as String: true,
    ]
    var item: CFTypeRef?
    return SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess ? (item as! SecKey) : nil
  }

  private func remove(_ alias: String) {
    SecItemDelete([kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(alias)] as CFDictionary)
  }

  public func definition() -> ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("generate") { (alias: String) -> [String: Any] in
      self.remove(alias)
      func make(secureEnclave: Bool) -> SecKey? {
        var attrs: [String: Any] = [
          kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
          kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: self.tag(alias)],
        ]
        if secureEnclave { attrs[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave }
        var error: Unmanaged<CFError>?
        return SecKeyCreateRandomKey(attrs as CFDictionary, &error)
      }
      var hardware = true
      var key = make(secureEnclave: true)
      if key == nil { hardware = false; key = make(secureEnclave: false) } // simulators have no Secure Enclave
      guard let priv = key, let pub = SecKeyCopyPublicKey(priv),
            let raw = SecKeyCopyExternalRepresentation(pub, nil) as Data? else {
        throw NSError(domain: "DeviceKey", code: 1, userInfo: [NSLocalizedDescriptionKey: "The device key could not be created."])
      }
      let der = Data(self.spkiHeader) + raw
      let body = der.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
      return ["publicKeyPem": "-----BEGIN PUBLIC KEY-----\n\(body)\n-----END PUBLIC KEY-----", "hardwareBacked": hardware]
    }

    AsyncFunction("exists") { (alias: String) -> Bool in self.privateKey(alias) != nil }

    AsyncFunction("sign") { (alias: String, message: String) -> String in
      guard let key = self.privateKey(alias) else {
        throw NSError(domain: "DeviceKey", code: 2, userInfo: [NSLocalizedDescriptionKey: "The device key is missing."])
      }
      var error: Unmanaged<CFError>?
      guard let sig = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, Data(message.utf8) as CFData, &error) as Data? else {
        throw NSError(domain: "DeviceKey", code: 3, userInfo: [NSLocalizedDescriptionKey: "Signing failed."])
      }
      return sig.base64EncodedString()
    }

    AsyncFunction("remove") { (alias: String) in self.remove(alias) }

    AsyncFunction("integrity") { () -> [String: Any?] in
      let paths = ["/Applications/Cydia.app", "/Library/MobileSubstrate/MobileSubstrate.dylib", "/bin/bash", "/usr/sbin/sshd", "/etc/apt"]
      #if targetEnvironment(simulator)
      let jailbroken = false
      #else
      let jailbroken = paths.contains { FileManager.default.fileExists(atPath: $0) }
      #endif
      #if DEBUG
      let debuggable = true
      #else
      let debuggable = false
      #endif
      return ["rooted": jailbroken, "debuggable": debuggable, "signingCertSha256": nil,
              "osVersion": "iOS \(UIDevice.current.systemVersion)", "model": UIDevice.current.model]
    }
  }
}
