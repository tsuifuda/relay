# Cloudflareへの導入

Worker + D1 + Cloudflare Accessを、使う人自身のアカウントでセットアップします。新規の閾値版は[管理画面を使う導入手順](#管理画面から設定する場合新規の閾値版)から始めてください。冒頭の手順は旧スタンドアローン版です。このリポジトリのルートはRelay本体です。過去のボタン検証に使った `cloudflare-button-smoke/` はD1接続専用で、本体は起動しません。

## 1. 配布設定を作る

```sh
npm ci
cp wrangler.jsonc wrangler.deploy.jsonc
npx wrangler d1 create passkey-vault-relay
```

`wrangler.deploy.jsonc` に自分のWorker名とD1の名前・IDを設定します。バインディング名 `RELAY_DB` と `migrations_dir: "migrations"` はそのまま。運用するホストへのルートを追加し、使わない `workers.dev` とプレビューURLは無効のままにします。必要なら未受領の招待を定期削除するために `"triggers": {"crons": ["*/15 * * * *"]}` を設定します。

```sh
npx wrangler d1 migrations apply RELAY_DB --remote --config wrangler.deploy.jsonc
npx wrangler deploy --config wrangler.deploy.jsonc --dry-run
npx wrangler deploy --config wrangler.deploy.jsonc
```

`wrangler.deploy.jsonc` はGitの管理対象外です。個別の実アカウントID・D1 ID・主体IDを公開設定にコピーしないでください。まずAPIを無効のままデプロイし、Accessを設定してから有効にします。詳しくは [Workerのルーティング](https://developers.cloudflare.com/workers/configuration/routing/) と [D1のマイグレーション](https://developers.cloudflare.com/d1/reference/migrations/)。

## 2. 認証を付ける

Cloudflare Accessで、実際のホストの `/api/relay/*` を対象にアプリケーションを作り、許可する利用者を絞ります。Worker全体に保護を適用する場合は紹介ページもログインが必要です。 [Cloudflare AccessでWorkerを保護](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)

| Workerのランタイム変数 | 値 |
| --- | --- |
| `RELAY_AUTH_MODE` | `access`（従来の `access-preview` も互換） |
| `ACCESS_TEAM_ORIGIN` | `https://<チーム名>.cloudflareaccess.com`。末尾スラッシュなし |
| `ACCESS_AUDIENCE` | 対象アプリケーションのAUD |
| `RELAY_ACCESS_ORIGIN` | ブラウザから見えるRelayのHTTPSオリジン。末尾スラッシュなし |
| `RELAY_APPROVER_SUBJECTS` | 承認を許可する `sub` をカンマ区切りで記入。最初は空欄で可 |

`LOCAL_RELAY`・`PROBE_ORIGIN` は公開環境に設定しません。ダッシュボードでランタイム変数を管理する場合、以後も値を維持する設定でデプロイしてください。たとえばWranglerでは `--keep-vars` を指定します。

## 3. 役割とオリジンを確かめる

1. 未ログインでは `/api/relay/me` が通らないことを確認。
2. Aがログインして `/api/relay/me` から取得した `subject` を承認者に登録。Aは `canApprove: true`、Bは `false` を確認。
3. 導入アプリの管理画面とRelay APIは**同じHTTPSオリジン**から見えるようにする。Workerルート等で APIだけをRelayに渡し、Appの画面はAppが返す。別ドメインからの直接ブラウザ呼び出しやCORSは現在サポートしない。
4. 架空のデータで招待・受領・再取得・取り消しを確認。WorkerはブラウザのオリジンとWebAuthn RP IDを検証するため、ドメインを後から変えるなら既存のパスキーへの影響を先に確認する。

SDKはアプリ側に `npm install @batakostudio/passkey-vault-sdk@0.1.0` で導入します。このRelayと組み合わせて検証済みの版です。Relay本体はSDKを実行時に使いません。

## アプリとRelayを別々のWorkerにする

Cloudflareでアプリも動かすなら、ブラウザにはアプリのHTTPSオリジンだけを見せ、アプリWorkerが `/api/relay/*` だけを非公開のRelay Workerへ [Service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) で転送します。RelayのDBには鍵の受け渡し用データだけを置き、アプリの暗号文はアプリ自身のDBで管理します。SDKはアプリのブラウザ側に組み込みます。

1. Accessは**ブラウザから見えるアプリ側のURL**に設定します。対象は少なくとも `/api/relay/*` と管理画面です。
2. Relay Workerの `workers_dev` と `preview_urls` は `false` のままにして、公開ルートは付けません。専用のD1をバインドします。Relayの `RELAY_ACCESS_ORIGIN` はアプリのHTTPSオリジン、`ACCESS_AUDIENCE` はアプリを守るAccess設定のAUDです。パスキーのRP IDもアプリ側のホスト名になります。
3. アプリのWrangler設定に `services: [{ "binding": "RELAY", "service": "実際のRelayのWorker名" }]` を追加します。アプリWorkerは、たとえば既存のルーティングに次の分岐を入れます。

```js
if (new URL(request.url).pathname.startsWith("/api/relay/")) {
  return env.RELAY.fetch(request);
}
```

元のRequestを転送するため、ブラウザのURL、Origin、Accessが付けた署名付きJWTを維持できます。別ホストにURLを書き換えたり、ユーザーIDを独自ヘッダーで渡して本人確認の代わりにしたりしません。RelayもJWTとOriginを検証します。アプリ側のデータAPIではアプリ自身で閲覧権限を検証します。

未ログインの拒否、A・Bの権限、鍵の取得、アプリ側の暗号文の復号を別々に確認してください。ブラウザの管理画面を別ドメインに移す場合は、登録済みのパスキーをそのまま使えるとは限りません。

### 閾値復号の共有サービス（旧固定設定方式）

共有サービスは `wrangler.sharing.jsonc` を使う独立 Worker です。Relay とは異なる
管理権限・Access アプリ・D1 を使い、同じデプロイ資格情報を与えません。
共有・復旧画面を利用者に配るWebサイトも、Relay の管理者が書き換えられない場所に置きます。
Relay DB、Relay の持ち分、端末の持ち分、復旧コードを共有 Worker に設定しません。

- `SHARING_ORIGIN`: 共有用 HTTPS オリジン。アプリはここから共有 API と端末のパスキーを扱います。
- `SHARING_ACCESS_TEAM_ORIGIN` / `SHARING_ACCESS_AUDIENCE`: 共有用 Access の発行元と Audience。Relay の Audience は流用しません。
- `SHARING_DB`: 共有専用 D1。 `migrations-sharing` だけを適用します。
- `SHARING_VAULT_ID` / `SHARING_EPOCH`: 独立した運用者が管理する保管庫 ID と現世代。
- `SHARING_OWNER_SUBJECT` / `SHARING_OWNER_DEVICE` / `SHARING_OWNER_PROOF`: 信頼できる初期設定で照合した共有元の本人・端末 ID・端末の署名公開鍵。
- `SHARING_REVOKER_SUBJECTS`: 共有サービスで失効だけを行える本人 ID の一覧。共有元の変更を許可する設定ではありません。

初回は信頼できるブラウザで設定ファイルと、バックアップファイル・復旧コードを作ります。
バックアップファイルと復旧コードは、設定ファイルとは別に扱い、互いにも別の場所に保管します。復旧時は信頼できる現世代の
参照情報と照合し、新しい端末へブラウザ内で持ち分を戻します。
共有元を変更する場合は、独立した共有サービス側で新しい端末の公開鍵を照合し、
明示的に設定し直します。端末の失効は Relay と共有サービスの両方に適用してください。
公開前に、独立した配信と権限設定、両サービスの失効操作、復旧後の再登録を
検証環境で通してから運用してください。

共有サービスに付属の運用画面は `npm run build:sharing-ui` でビルドし、共有用オリジンの
`/devices` から使います。共有用 Access は画面・アセット・API を同じ認証で保護します。
新規保管庫の初期設定時だけ `SHARING_SETUP_ONLY=1` にして、運用者が画面で端末登録と設定ファイルの作成を行います。
この間、共有を含む通常の操作は無効です。設定ファイルを保存し、バックアップファイルと復旧コードを別々に保管してから共有元の署名公開鍵を
`SHARING_OWNER_PROOF` に固定し、公開の現世代参照情報を `SHARING_ACTIVE_REFERENCE` に設定して
初期設定専用モードを解除します。既存保管庫には初期設定専用モードを使わないでください。

閾値版のRelay APIの設定は `wrangler.threshold.jsonc` です。この Worker は共有画面、復旧コード、
初期設定処理を含みません。既存の `wrangler.jsonc`（スタンドアローン版）とは分けてください。
共有 Worker とRelayそれぞれに別の検証ホスト・DB・Access Audienceを設定し、検証用の
アカウント／デプロイ権限でだけ操作します。Relay用の持ち分は Worker のシークレットに
登録し、公開設定やソースには書きません。

#### 初回の保管庫を作る

1. 共有サービスの運用者が、新規の保管庫 ID、所有者の Access 本人 ID、未使用の所有端末 ID、世代 `1` を共有用の設定に指定します。初期設定専用モードを有効にした共有用オリジンで、所有者が `/devices` からパスキーを登録します。
2. 「バックアップと設定ファイルを作る」を押し、バックアップファイルと復旧コードを別々に保存します。Relay用の設定と共有サービス用の公開設定も保存します。設定ファイル、バックアップファイル、復旧コードはブラウザで作ります。保存を確認し、「初期設定を完了」を押します。初回設定の完了後、画面上の保存リンクと復旧コードは消えます。
3. Relay運用者に渡すのは `passkey-vault-relay-setup.json` だけです。その `vaultId` を `THRESHOLD_VAULT_ID` に、`relaySecret` を Worker Secret の `THRESHOLD_RELAY_SHARE` に設定します。Relay用の設定ファイル自体をリポジトリに置かないでください。データを書き込むアプリには `publicKey` だけを設定します。
4. 共有サービスの運用者は、本人から受け取った公開設定を照合し、`node scripts/sharing-owner-config.mjs activate passkey-vault-sharing-reference.json` の出力を共有用設定の `vars` に反映します。`SHARING_SETUP_ONLY` を削除してから共有サービスをデプロイします。Relay側では別の手順で、画面の「Relay側の登録情報」に出る所有端末の公開情報を照合して登録を承認します。

#### 所有端末をすべて失った場合

1. Relayと共有サービスの両方で、失った端末を失効させます。共有サービスの運用者が所有者本人を確認し、同じ保管庫・同じ現世代の公開設定を維持したまま、未使用の端末 ID を `SHARING_RECOVERY_DEVICE` に設定します。初期設定専用モードには戻しません。
2. 所有者は信頼できる共有用オリジンの `/devices?recover=1` を新しい端末で開き、パスキーを登録します。保存していた現世代のバックアップファイルと復旧コードで「復旧する」を押します。持ち分の確認と保存はブラウザ内で完結します。復旧コードもバックアップもRelayや共有サービスに送られません。
3. 共有サービスの運用者は、端末に表示された切り替え用の公開情報を本人と照合し、JSONとして保存します。`node scripts/sharing-owner-config.mjs promote active-sharing.json recovered-owner.json` で得られる公開設定を共有用の `vars` に反映し、`SHARING_RECOVERY_DEVICE` を削除して再デプロイします。`active-sharing.json` は現在の共有 Worker の JSON 設定で、`vars` として現在の公開設定と指定済みの復旧端末 ID を含むものです。候補の登録や復旧操作だけで、共有元は切り替わりません。
4. Relay側でも「Relay側の登録情報」をもとに新端末を承認します。新端末で通常の `/devices` を開き、以前と同じ保管庫のデータを復号できることを確認します。Relay側の持ち分・保管庫の公開鍵・既存の暗号文を作り直す必要はありません。

この手順は既存データを読むための復旧です。Accessへのログイン自体を復旧する機能ではありません。復旧先の承認や切り替えに、復旧コードを他人へ渡す操作はありません。

### 管理画面から設定する場合（新規の閾値版）

新規導入では、上の固定設定方式の代わりに、同梱された管理画面を使えます。以下の運用操作では端末のコンソールや設定ファイルの編集は不要です。

**導入担当者が一度だけ行うこと。** Relayと共有サービスを別の HTTPS オリジン、D1、Accessアプリ、デプロイ権限で用意し、それぞれの全リクエストをAccessで保護します。D1には各サービスのマイグレーションをすべて適用します。Relayの管理者は `RELAY_APPROVER_SUBJECTS`、共有サービスの管理者は `SHARING_ADMIN_SUBJECTS` に、本人確認済みのAccessの本人IDを登録します。固定設定方式の保管庫・鍵の環境変数を、この管理方式と併用しないでください。Relay管理画面に表示される案内に従い、ブラウザで生成した32バイトのランダム値を、CloudflareダッシュボードでRelay専用のWorker Secret `THRESHOLD_MANAGEMENT_KEY` として設定します。このキーの管理権限は共有サービスに与えません。データ書き込み側には開発者がRelayの `ThresholdRegistry` サービスバインディングを設定し、`configuration()` で現在の保管庫IDと暗号化用公開鍵を取得してから暗号化と暗号文の登録を行います。アプリの設定に保管庫のIDや公開鍵を手で転記する必要はありません。

**日常の運用担当者が行うこと。**

1. 共有サービスの `/manage` から「初期設定を開始」。所有者は共有サービスの `/devices` でパスキーを登録して「バックアップと設定ファイルを作る」を押し、バックアップファイルと復旧コードを分けて手元に保管します。
2. 「端末の登録承認」（復号支援サービスの `/manage`）で、管理者が「サービスの初期設定ファイル」を最初に一度だけ読み込みます。続けて所有者の端末を確認し、その端末から受け取った「この端末の確認ファイル」を選んで承認します。「保管庫の設定・復旧」（共有サービスの `/manage`）では、管理者が保管庫の設定ファイルを読み込みます。**両画面の保管庫IDと鍵のバージョンが一致してから**アプリのデータを保存します。
3. 新しい端末で「端末登録を申請」を押します。管理者は「端末の登録承認」で、申請に表示された照合コードを本人の端末と見比べて承認します。閲覧できるようにするには、既存の所有端末から別途共有を許可します。紛失した端末は両サービスの管理画面で利用を停止します。
4. 所有端末をすべて失った場合は、共有側の画面で「新しい端末での復旧を許可」を押します。所有者は `/devices?recover=1` で新端末を登録し、保存したバックアップファイルを選び、復旧コードを入力します。その後、共有管理者は管理画面に届いた復旧申請を本人と端末に照合して承認し、Relay管理者も新端末を承認します。共有側の復旧申請にファイルの受け渡しは不要です。データの再暗号化はしません。

「サービスの初期設定ファイル」には秘密の情報が入っています。本人確認済みの復号支援サービスの管理者だけに渡し、読み込み後も安全に扱ってください。「この端末の確認ファイル」には、端末を識別する情報が入っています。通常の追加端末は画面から申請できるので、確認ファイルを渡す必要はありません。復旧用のバックアップファイルと復旧コードは、どちらの管理画面にも提出しません。管理APIのアクセスにも両サービスそれぞれのAccess認証と管理権限が必要です。検証用の接続経路は管理方式では無効です。

#### 画面間の移動を用意する

共有サービスの設定 SHARING_APP_URL に導入先アプリの固定HTTPS URLを指定すると、端末管理に「アプリに戻る」が表示されます。共有サービスの管理者だけに「復旧の設定を開く」へのリンクが表示されます。

同じ人が両サービスを運用する場合に限り、各サービスの MANAGEMENT_PEER_ORIGIN にもう一方の管理サービスのHTTPSオリジンを、MANAGEMENT_CROSS_LINK_SUBJECTS に両方を担当する本人IDを設定できます。リンクは元サービスの管理者かつ指定された本人にしか表示されません。移動先でもそのサービスのAccessと管理権限を検証します。URLに復旧コード、バックアップ、セッション情報は含めません。

#### JSONを手渡さず端末登録を申請する

導入担当者はRelayの `RELAY_ENROLLMENT_ORIGIN` に共有サービスの固定HTTPSオリジンを設定します。共有 Worker には `RELAY_ENROLLMENT` という名前でRelayの `ThresholdEnrollment` エントリーポイントを指すService Bindingを設定します。専用の公開Relay URLを追加する必要はありません。

利用者は共有サービスにログインし、登録済みの端末から申請します。共有サービスがログイン本人と登録済み端末を確認し、Relayが端末署名を再検証します。送るのはログインで確認した本人ID、端末の公開情報、任意の端末表示名です。メールアドレスは申請情報に含めません。APIの受付から管理者の承認までは最大24時間、同じ本人の新規申請は10分に5件までです。管理画面の照合コードは復旧コードではありません。申請機能を設定したRelayでは、端末のJSONをアップロードする旧承認APIを無効にします。
