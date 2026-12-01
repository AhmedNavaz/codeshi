import CryptoKit
import Foundation
import Security
import UserNotifications

/// Decrypts end-to-end encrypted Codeshi push alerts on-device before iOS displays them (#23, #207).
///
/// The paired computer encrypts { title, body, tag, projectId } with AES-256-GCM (12-byte IV || ciphertext || 16-byte tag,
/// AAD = "codeshi-push-v1") using a dedicated per-pairing notification key stored in a narrowly scoped shared Keychain
/// access group. The pairing room key and Face ID key never live in this group.
/// If the key is unavailable (for example before first unlock after reboot), rotated, or decryption fails, the system
/// shows only the generic fallback ("Codeshi" / "Open Codeshi to see what’s waiting.").
final class NotificationService: UNNotificationServiceExtension {
  private static let keychainService = "codeshi-push:no-auth"
  private static let keychainKey = "codeshi.push-key"
  private static let aad = Data("codeshi-push-v1".utf8)
  private static let fallbackTitle = "Codeshi"
  private static let fallbackBody = "Open Codeshi to see what’s waiting."

  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
    self.bestAttemptContent = mutable

    // Always ensure a safe generic fallback before attempting decryption.
    if mutable.title.isEmpty { mutable.title = Self.fallbackTitle }
    if mutable.body.isEmpty { mutable.body = Self.fallbackBody }

    if let decrypted = decryptPayload(from: request.content.userInfo) {
      if let title = decrypted.title, !title.isEmpty {
        mutable.title = String(title.prefix(80))
      }
      if let body = decrypted.body {
        mutable.body = String(body.prefix(100))
      }
      if let projectId = decrypted.projectId, !projectId.isEmpty {
        mutable.threadIdentifier = "workspace:\(projectId)"
        var updatedInfo = mutable.userInfo
        updatedInfo["codeshiDecryptedProjectId"] = projectId
        mutable.userInfo = updatedInfo
      }
    }

    contentHandler(mutable)
  }

  override func serviceExtensionTimeWillExpire() {
    if let contentHandler, let bestAttemptContent {
      if bestAttemptContent.title.isEmpty { bestAttemptContent.title = Self.fallbackTitle }
      if bestAttemptContent.body.isEmpty { bestAttemptContent.body = Self.fallbackBody }
      contentHandler(bestAttemptContent)
    }
  }

  private struct StoredKey: Decodable {
    let key: String
    let kid: String?
  }

  private struct DecryptedAlert: Decodable {
    let title: String?
    let body: String?
    let tag: String?
    let projectId: String?
  }

  private func decryptPayload(from userInfo: [AnyHashable: Any]) -> DecryptedAlert? {
    guard let codeshi = userInfo["codeshi"] as? [AnyHashable: Any],
          let ct = codeshi["ct"] as? String,
          let combined = base64URLDecode(ct),
          let stored = readStoredKey()
    else {
      return nil
    }

    if let payloadKid = codeshi["kid"] as? String, !payloadKid.isEmpty,
       let storedKid = stored.kid, !storedKid.isEmpty,
       payloadKid != storedKid {
      return nil
    }

    guard let keyData = base64URLDecode(stored.key), keyData.count == 32 else {
      return nil
    }

    do {
      let box = try AES.GCM.SealedBox(combined: combined)
      let plaintext = try AES.GCM.open(box, using: SymmetricKey(data: keyData), authenticating: Self.aad)
      return try JSONDecoder().decode(DecryptedAlert.self, from: plaintext)
    } catch {
      return nil
    }
  }

  private func readStoredKey() -> StoredKey? {
    let encodedKey = Data(Self.keychainKey.utf8)
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.keychainService,
      kSecAttrGeneric as String: encodedKey,
      kSecAttrAccount as String: encodedKey,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: kCFBooleanTrue as Any,
    ]
    if let accessGroup = Bundle.main.object(forInfoDictionaryKey: "CodeshiKeychainAccessGroup") as? String,
       !accessGroup.isEmpty {
      query[kSecAttrAccessGroup as String] = accessGroup
    }

    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let data = item as? Data else {
      return nil
    }
    return try? JSONDecoder().decode(StoredKey.self, from: data)
  }

  private func base64URLDecode(_ text: String) -> Data? {
    var base64 = text
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let remainder = base64.count % 4
    if remainder > 0 {
      base64.append(String(repeating: "=", count: 4 - remainder))
    }
    return Data(base64Encoded: base64)
  }
}
