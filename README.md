# Passkey Vault Relay

English · [日本語](README.ja.md)

**Keep sensitive fields in your app database encrypted, while letting approved people open them in their browser.** Passkey Vault Relay is a self-hosted decryption support service. It contributes to decryption without storing your application records.

> This repository describes the unreleased threshold-decryption version and its matching [SDK source](https://github.com/BatakoStudio/passkey-vault-sdk). The previous standalone setup remains available at the [v0.1.0 tag](https://github.com/BatakoStudio/passkey-vault-relay/tree/v0.1.0). There is no automatic migration of existing standalone records.

## Three roles

| Component | Responsibility |
| --- | --- |
| Your app + SDK | Encrypts selected fields with the vault public key and stores ciphertext in your database. The browser displays the plaintext after decryption. |
| Sharing service | Serves the device, sharing and recovery screens from its own HTTPS origin. An existing authorized device encrypts its share for the recipient. |
| Decryption support service | Approves device registration and uses its own share to provide a record-specific decryption contribution for authenticated, approved devices. It does not receive the browser’s share or the recovery code. |

**Approving a device in Device Registration Approval does not let it read existing data.** The existing authorized device must grant sharing separately. Revoke lost devices in both Device Registration Approval and Vault Setup & Recovery; revocation prevents new cooperation and does not take back plaintext or other material already copied.

## Set up a test deployment

1. Use matching revisions of the threshold SDK and the decryption support service. Set up the decryption support and sharing Workers from [wrangler.threshold.jsonc](wrangler.threshold.jsonc) and [wrangler.sharing.jsonc](wrangler.sharing.jsonc). Use separate HTTPS origins, D1 databases, Access applications, and deployment permissions. Follow the [managed setup guide (Japanese)](docs/deployment.md#管理画面から設定する場合新規の閾値版), including the private enrollment binding.
2. Apply `migrations-threshold` to the decryption support service’s D1 and `migrations-sharing` to the sharing service’s D1. Build the device screen with `npm run build:sharing-ui`. On the sharing service, start setup in Vault Setup & Recovery (`/manage`) and register the owner in This Device & Sharing (`/devices`). Keep the encrypted backup file and matching recovery code in separate places. Finish setup in Device Registration Approval and Vault Setup & Recovery.
3. Grant a test device access and verify registration alone is insufficient. Confirm that the same ciphertext can be read after sharing and recovery, and that a revoked device cannot obtain a new decryption contribution.

The [API guide (Japanese)](docs/api.md#閾値版の管理api) explains server integration. Test fixtures, including `/verify`, its saving API and its database migration, are not part of the deployment above.

## Check from source

Place the matching independent SDK checkout at `packages/passkey-vault-sdk` for the source integrations and UI build. Install dependencies in both checkouts (Node.js 22.16+):

```sh
npm ci
npm --prefix packages/passkey-vault-sdk ci
npm run test:threshold:integration
npm run build:sharing-ui
```

## Security boundary

The separation assumes decryption support service operators **cannot change the sharing or recovery pages that users open** or obtain the backup file or recovery code. Verify those permissions in your setup. A hijacked device or tampered page can expose data when a reader opens it. There is no independent security audit claimed, and a fresh deployment with independent production permissions still needs validation before use with real sensitive data.
