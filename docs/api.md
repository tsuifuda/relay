# APIと鍵の流れ

新規の閾値版は[閾値版の管理API](#閾値版の管理api)を参照してください。次の2節は旧スタンドアローン版のリファレンスです。

プレフィックスは `/api/relay/`。Accessでログインしたブラウザの同一オリジンで使用します。POSTで本文がある場合はJSONです。招待ID・本人IDは鍵そのものではありませんが、URLやログへの不要な出力を避けてください。

| 呼び出し | 誰が / 何をする |
| --- | --- |
| `GET me` | ログイン済みの人。本人の `subject` と `canApprove` |
| `POST new` | 承認者A。`{mode:"device"\|"server",recipientSubject}` でBを指名。返り値の `id` が招待ID |
| `GET {id}/mode` | 指名されたB。保管方式を確認 |
| `POST {id}/registration-options` | B。サーバー保管のパスキー登録チャレンジを発行 |
| `POST {id}/apply` | B。`publicKey`（受け渡し用RSA公開鍵のSPKIバイト配列）。サーバー保管では `server:{challengeId,registration,prfSalt,transitBox}` も送る |
| `GET {id}/status` | 招待したA。申請済みかと、申請された公開鍵を確認 |
| `POST {id}/approve` | A。`{approval}`: Bの受け渡し用公開鍵で暗号化した保管庫の秘密鍵。既存との互換用の `record` は省略可。本番のアプリデータはApp側に置く |
| `GET {id}/collect` | B。`{approval,record}`。鍵だけ運ぶ場合 `record:null` |
| `POST {id}/receipt` | B。復号と指定先への保存が成功したときだけ受領を記録 |
| `POST server/read-options` → `POST server/read` | B。サーバー保管時。後者に `{challengeId,assertion}`。受領済みの `id,salt,transitBox,approval,record` を返す |
| `POST {id}/revoke` / `GET {id}/history` | 招待したA。取り消し / 承認・受領・失効の履歴 |

`record` 付きの旧APIには `GET {id}/record`（`page=1` または `page=2`）もあります。鍵だけで承認した場合は存在しないため404。汎用DB APIではありません。

## クライアント側で行うこと

1. Aが `createVaultVersion()` で保管庫の鍵を作ります。アプリの書き込み側が必要とするのは公開部分だけ。機密項目の暗号文は `encryptVaultRecord` で作り、アプリのDBに保存します。レコードIDとフィールド名を合わせた安定した文字列（例：`case:42:ip`）を使います。
2. Bは `newVault()` で受け渡し用鍵を作り、公開鍵だけで申請。Aは `seal(Bの公開鍵, "grant:" + 招待ID, JSON.stringify(保管庫の秘密鍵))` で承認用の暗号文を作ります。利用アプリはどの保管庫・鍵世代への承認かを自分のデータで管理します。
3. Bは同じ `"grant:" + 招待ID` を指定して `read` で受け渡しを開きます。端末保管では秘密鍵をそのまま永続化せず、パスキーPRF等を使って `grant` で包み、暗号化済みの箱を端末に保存してから受領します。
4. サーバー保管では、Bの受け渡し用の秘密鍵を `grant(秘密鍵, PRF出力, "relay-server-transit")` で包み、その箱を `transitBox` として申請します。PRFの出力ではなく、PRFに使った32バイトのソルトを `prfSalt` として送ります。再取得後は同じソルトと用途文字列で箱を開きます。用途文字列は導入アプリのプロトコルで固定し、過去の検証画面との互換は別途確認してください。
5. アプリ上でログを表示するとき、秘密鍵を使って `decryptVaultRecord` し、ブラウザに表示。PDFもアプリの扱いです。本人確認とPRFの取得を別々のユーザー操作にするなど、対象ブラウザで試してください。

`401` は未認証、`403` は権限・オリジン・パスキー等の拒否、`409` は招待の段階違い、`400` は入力不正です。失敗時に生の鍵や認証データをログ出力しないでください。Workerは招待・状態・識別子を扱うため、メタデータを秘匿する方式ではありません。

### 閾値版の管理API

新規の管理方式でのみ有効です。両サービスの `/manage` が下記JSON APIを使います。各リクエストは同じサービスのHTTPSオリジンから `POST application/json` とし、Cloudflare Accessが確認した管理者本人の権限で実行します。

| サービス | API | 入力 |
| --- | --- | --- |
| 共有 | `/api/sharing/manage/status` | `{}` |
| 共有 | `/api/sharing/manage/begin` | `{}` または `{ ownerSubject }` |
| 共有 | `/api/sharing/manage/activate` | 所有者が出力した共有サービス用の公開設定 |
| 共有 | `/api/sharing/manage/revoke` | `{ deviceId }` |
| 共有 | `/api/sharing/manage/reserve` | `{}`。既存の所有端末は失効済みであること |
| 共有 | `/api/sharing/manage/promote` | 端末からの復旧申請を管理者が確認した後に `{}`。固定設定から移行するための公開情報入力も受理可能。 |
| Relay | `/api/threshold/manage/status` | `{}` |
| Relay | `/api/threshold/manage/install` | 所有者が出力したRelay用の設定。未設定時のみ |
| Relay | `/api/threshold/devices/approve` | 端末の公開登録情報 |
| Relay | `/api/threshold/devices/revoke` | `{ vaultId, deviceId }` |

Relay側の管理APIから共有情報を操作することはできません。復旧コードとバックアップファイルを入力する管理APIはありません。書き込み用の `ThresholdRegistry.configuration()` はサービスバインディング経由で公開設定だけを返し、HTTPからは呼び出せません。

導入アプリとRelayを別オリジンにする場合、アプリのWorkerは、アプリで認証した本人の閲覧リクエストだけをService BindingでRelayへ送れます。アプリのAccess JWTやCookieは送らず、`signApplicationRead` が発行する閲覧専用の短命な署名を使います。署名は本人ID、閲覧ルート、送信する本文、送信元と宛先にひもづきます。Relayには `RELAY_READER_ORIGIN` と署名の公開鍵を `RELAY_READER_PUBLIC_JWK` に指定し、署名用の秘密鍵はアプリ側にだけ置きます。この経路から管理・承認・失効は実行できません。

復旧した端末のブラウザは `/api/sharing/recovery-ready` に、復旧先として予約された端末の署名付き通知を送ります。通知だけでは共有元が変わらず、バックアップ・復旧コード・復号されたデータは送られません。

共有サービスの `/api/sharing/relay-enroll` は、ログイン済みの登録端末が署名した申請を受け付けます。Relayの `ThresholdEnrollment` は非公開のService Bindingで、申請の受付だけを担当します。Relay管理者は `/api/threshold/manage/status` の承認待ち一覧を確認し、`/api/threshold/manage/approve-enrollment` に `{ requestId, code }`、却下は `/api/threshold/manage/reject-enrollment` に `{ requestId }` を送ります。どちらもRelayの管理者本人の認証が必要です。端末の登録承認では既存データを読めるようにならず、共有サービスでの閲覧許可とは別です。
