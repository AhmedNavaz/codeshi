# Codeshi Push Service

Stateless Cloudflare Worker that delivers encrypted alert notifications and generic Live Activity count updates to the Codeshi native mobile app ([#207](https://github.com/AhmedNavaz/codeshi/issues/207), [#23](https://github.com/AhmedNavaz/codeshi/issues/23)).

## Privacy & authentication

- **No storage, no logs of user data.** The Worker keeps no database, KV store or logs of device tokens, sender keys or notification payloads.
- **Stateless pairing-bound grants.** When the native app enables notifications or Live Activity, it posts its native push token and its paired computer's P-256 public key to `POST /v1/bind` and receives an HMAC-SHA256-signed grant (`GRANT_SECRET`). The grant goes to the paired computer over the existing end-to-end encrypted relay.
- **Sender Proof-of-Possession.** Every `POST /v1/send` request must include both a valid grant and an ES256 signature (`X-Codeshi-Timestamp` + `X-Codeshi-Signature`) from the matching computer's private key.
- **Encrypted alerts.** Alert notifications carry only AES-256-GCM ciphertext (`ciphertext`). Plaintext `title`/`body` fields from callers are rejected. On iOS, APNs delivers generic fallback text (`"Codeshi"`) with `mutable-content: 1`, and the on-device Notification Service Extension decrypts the alert locally. On Android, FCM delivers a data-only message decrypted on the phone.
- **Generic Live Activity state.** Live Activity pushes (`start`, `update`, `end`) accept only integer `working` and `needs` counts and timestamps — never workspace names, commands or messages.

## Required secrets (Cloudflare console / Wrangler)

Never commit secrets to this repository. Set them with `wrangler secret put`:

```sh
cd push-service
npx wrangler secret put GRANT_SECRET             # 32+ random bytes (e.g. openssl rand -base64 32)
npx wrangler secret put APNS_KEY_P8              # Apple Push Notification Auth Key (.p8 PEM)
npx wrangler secret put APNS_KEY_ID              # 10-character Apple Key ID
npx wrangler secret put APNS_TEAM_ID             # 10-character Apple Team ID (2W983VKWJH)
npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON # Google Cloud service account JSON (Android)
```

## Testing locally

```sh
cd push-service
npm test
```

## Free-plan limits to check before shipping

- Cloudflare Workers Free: 100,000 requests/day, 10 ms CPU/invocation (WebCrypto JWT + HMAC + ECDSA stays well under budget).
- Apple Push Notification service (APNs): included with the Apple Developer Program; respect iOS Live Activity push budgets.
- Firebase Cloud Messaging (FCM HTTP v1): free for message delivery on Spark.
