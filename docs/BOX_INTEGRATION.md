# Box 連携 設計書 — Ondotori Auto Archive v1.2.0

対象バージョン: v1.2.0（2026年12月17日）
関連: `src/server/lib/box/*`, `src/server/routes/box.ts`, `src/views/BoxView.tsx`, `.env.example`

---

## 0. このバージョンで実装したこと / していないこと

| 区分 | 内容 |
| --- | --- |
| 実装済み | Box OAuth 2.0（Authorization Code + PKCE + state）／接続状態の表示（接続済み・未接続・認証期限切れ・接続エラー・権限不足）／接続解除／接続確認／フォルダ一覧・階層移動・保存先選択／テストCSVの保存と再取得検証／テストファイルの削除（確認あり）／トークンの暗号化保存と更新の排他制御 |
| 設計のみ（未有効） | 日次自動バックアップ／月次CSVの自動生成／既存Excelの月次更新／古いバックアップの整理 |
| 変更なし | T&D WebStorage 接続、機器管理、月次CSV出力、ZIP、取得履歴、診断、Supabase 関連（`/api/archive*`, `/api/cron/*` はそのまま。Vercel Cron は追加しておらず、本番の自動実行は無効のまま） |

Vercel Cron / Functions は増やしていません（`api/index.ts` の 1 関数のみ。Functions 上限 12 に対して 1）。

---

## 1. 実装前の確認結果

| 確認項目 | 結果 |
| --- | --- |
| GitHub リポジトリ構成 | `api/index.ts`（唯一の Serverless Function）＋ `src/server/*`（内部ルーター）＋ `src/*`（React 画面）＋ `docs/` ＋ `scripts/`。`vercel.json` の rewrite で `/api/*` を `/api/index` に集約。 |
| フレームワーク | React 18 + TypeScript 5.7 + Vite 6 + Tailwind CSS 3。サーバーは Vercel Functions（`@vercel/node`）。追加依存は入れず、Node 22 標準の `fetch` / `FormData` / `Blob` / `node:crypto` のみ使用。 |
| Vercel の環境変数 | `APP_LOGIN_PASSWORD` / `SESSION_SECRET`（アプリのログイン）、`ONDOTORI_API_KEY` / `ONDOTORI_LOGIN_ID` / `ONDOTORI_LOGIN_PASS`、`SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`（既存・任意）、`CRON_SECRET`（既存）。**既存のものは変更・削除していません。** Box 用に 4 つ＋保存先 2 つを追加します（3 章）。 |
| 既存の認証機構 | アプリのパスワードログイン → HMAC 署名付き HttpOnly Cookie `ondotori_session`（SameSite=Strict、8時間）。`/api/box/*` のうち `callback` 以外はすべて `requireSession()`（セッション + 同一オリジン）を通過しないと実行できません。 |
| Box API の利用権限 | Box Developers のアプリ「Ondotori Box Auto Archive」に設定済みのスコープ（ファイル・フォルダの読み取り／書き込み）。本実装で使う API は `/oauth2/token`・`/oauth2/revoke`・`/2.0/users/me`・`/2.0/folders/{id}`・`/2.0/folders/{id}/items`・`/api/2.0/files/content`（アップロード）・`/2.0/files/{id}/content`（ダウンロード）・`DELETE /2.0/files/{id}` のみ。管理者承認が必要な操作（管理コンソール API 等）は使いません。 |
| 追加費用 | なし。Vercel Hobby の範囲（Functions 1、Cron 追加なし）＋ Upstash Redis Free（$0、250MB、500K コマンド/月）。トークン保存は1レコード＋ロックの数コマンドで、月の上限に遠く及びません。 |
| Vercel 無料枠での動作条件 | 関数実行時間は既存の `maxDuration: 300`（Hobby 上限）のまま。Box 呼び出しは 1 回あたり 15〜60 秒のタイムアウトで、テスト保存は 1 リクエスト内で完了（数秒）。Cron は追加しないため Hobby の Cron 制限には触れません。 |

参考文献: Box Dev Docs「Refresh a token」（リフレッシュトークンは60日・1回限り、使用ごとに新しい値へ交代）https://developer.box.com/guides/authentication/tokens/refresh ／ Vercel Blob の Hobby 枠（1GB・10,000 simple ops・2,000 advanced ops）https://vercel.com/docs/vercel-blob/usage-and-pricing ／ Upstash Redis の Free 枠（$0・250MB・500K コマンド/月・REST API）https://upstash.com/pricing/redis

---

## 2. 構成図（今回の実装）

```
ブラウザ（BoxView.tsx）
   │  同一オリジンの /api/box/* のみ（トークンは受け取らない）
   ▼
api/index.ts ─ src/server/router.ts ─ routes/box.ts
   │                                    │
   │                                    ├─ lib/box/oauth.ts      state・PKCE・token/revoke
   │                                    ├─ lib/box/oauth.ts 接続レコード＋ロック＋自動更新
   │                                    ├─ lib/box/client.ts     Box REST 呼び出し
   │                                    ├─ lib/box/client.ts    接続テスト用の架空CSV
   │                                    └─ lib/box/store.ts      Upstash Redis REST（暗号文を保存）
   ▼
Box API (api.box.com / upload.box.com)      Upstash Redis (Free)
```

### 追加した API ルート（すべて既存の単一関数内）

| メソッド | パス | 内容 | 認証 |
| --- | --- | --- | --- |
| GET | `/api/box/status` | Box 連携の設定状況と接続状態（トークンは含まない） | セッション |
| POST | `/api/box/connect` | state・PKCE を発行し Box の認可URLを返す（state 束縛 Cookie を設定） | セッション + 同一オリジン |
| GET | `/api/box/callback` | Box からの戻り。state 検証 → コード交換 → 暗号化保存 → `/?tab=box&box=connected` へ 302 | state + Cookie |
| POST | `/api/box/disconnect` | Box でトークン無効化（ベストエフォート）→ 保存レコード削除 | セッション + 同一オリジン |
| POST | `/api/box/check` | Box の `/users/me` で接続確認し、最終接続確認日時を更新 | 同上 |
| GET | `/api/box/folders?folderId=` | 指定フォルダの情報（権限 `can_upload`）と子フォルダ一覧 | 同上 |
| POST | `/api/box/folder` | 保存先フォルダを確定（`can_upload === false` は拒否） | 同上 |
| POST | `/api/box/test-upload` | 8 手順の接続テスト（生成→保存→再取得検証） | 同上 |
| POST | `/api/box/test-file/delete` | テストファイル削除（`confirm: true` 必須・このアプリが保存したファイルIDのみ） | 同上 |

---

## 3. 環境変数（追加するもの）

| 変数名 | 必須 | 内容 |
| --- | --- | --- |
| `BOX_CLIENT_ID` | ○ | Box アプリの Client ID |
| `BOX_CLIENT_SECRET` | ○ | Box アプリの Client Secret（サーバー専用・コミット禁止） |
| `BOX_REDIRECT_URI` | ○ | `https://<本番ホスト>/api/box/callback`（Box Developers の登録値と完全一致。パスは固定・クエリ不可） |
| `BOX_TOKEN_ENCRYPTION_KEY` | ○ | AES-256-GCM の鍵。32 バイトを base64 / base64url / 16進64文字で指定（例: `openssl rand -base64 32`） |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | ○ | トークン（暗号文）の保存先。Vercel Marketplace 連携で入る `KV_REST_API_URL` / `KV_REST_API_TOKEN` でも可 |
| `BOX_AUTHORIZE_URL` / `BOX_API_BASE_URL` / `BOX_UPLOAD_BASE_URL` | — | テスト用の接続先上書き（通常未設定） |
| `BOX_TOKEN_STORE_DIR` / `BOX_ALLOW_INSECURE_REDIRECT` | — | ローカル開発専用。Vercel 上では使われません |

**既存の環境変数は削除も改名もしていません。**

---

## 4. Box OAuth 2.0 の流れとセキュリティ

1. 画面の「Boxに接続」→ `POST /api/box/connect`。
2. サーバーが `state`（32バイト乱数）と PKCE の `code_verifier`（48バイト乱数）を生成。
   - state レコード `{ codeVerifier, redirectUri, createdAt }` を **暗号化** して Upstash に保存（TTL 600 秒・`GETDEL` で一度きり消費）。
   - ブラウザには `state` の HMAC だけを `HttpOnly; SameSite=Lax; Path=/api/box; Max-Age=600; Secure` Cookie で渡す。
3. 認可URL: `https://account.box.com/api/oauth2/authorize?response_type=code&client_id=…&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256`（スコープは Box アプリ側の設定に従う。URL では要求しない）。
4. Box から `GET /api/box/callback?code=…&state=…`。セッション Cookie は SameSite=Strict のため届かない（クロスサイト遷移）。そこで **state Cookie とサーバー側 state レコードの両方** で「このブラウザが開始した認証」であることを検証する。クエリの `redirect_uri` は一切信用せず、state に保存した値・現在の `BOX_REDIRECT_URI` と一致することも確認する。
5. コード交換: `POST /oauth2/token`（`grant_type=authorization_code`、`code_verifier`、`client_id`、`client_secret`、`redirect_uri`）。
6. `/2.0/users/me` で接続アカウントを確認し、トークン一式・アカウント・日時を **AES-256-GCM** で暗号化して Upstash に保存（同一アカウントの再接続なら保存先フォルダ等は維持、別アカウントならリセット）。
7. `302 /?tab=box&box=connected`（失敗時は `?tab=box&box=error&code=…` で固定コードのみ。エラーコードは画面で日本語文に変換）。

PKCE について: Box は認可コードグラントで PKCE（`code_challenge` / `code_challenge_method=S256`）に対応しており、本実装は常に PKCE を併用します（コンフィデンシャルクライアントなので `client_secret` も併送）。

### トークン更新（リフレッシュ）

- Box のリフレッシュトークンは**60日・1回限り**（使うたびに新しい値へ交代）。
- アクセストークンは 60 分。期限の 60 秒前を切ったら、または Box が 401 を返したら更新する。
- 更新は `withLock(store, 'ondotori:box:lock:connection')` の中で「最新レコードを読み直す → 更新 → 書き込む」。Upstash は `SET NX PX` のロックで、解放は Lua で自分のトークンのときだけ削除。並行する 2 リクエストはロック待ち後に新しいトークンを読むため、**同じリフレッシュトークンを2回使わない**。
- 401 後の強制更新は「拒否されたアクセストークンがまだ保存値なら更新」する条件付きのため、同時多発 401 でも更新は 1 回。
- 更新の失敗:
  - `invalid_grant` 等（認証失効）→ 保存済みトークンは**書き換えず**、`status = expired` と最終エラーだけを記録し、画面は「認証期限切れ」＋再認証の案内にする。
  - 通信エラー・Box の一時障害 → レコードは一切変更しない（次回再試行できる）。

### ログ・画面への漏えい防止

- トークン・認証コード・`code_verifier`・Client Secret は `console.log` を含むいかなるログにも出さない（そもそも `console.*` を使っていない）。
- API の応答（`/api/box/status` など）にはトークンを含めない。画面が受け取るのは状態・アカウント名・日時・フォルダ・テスト結果のみ。
- エラーメッセージに認証ヘッダーやレスポンス本文の生データを含めない（Box の `code` と HTTP ステータスのみ日本語文へ変換）。
- localStorage / sessionStorage は使わない（Box 関連のブラウザ保存は state 束縛 Cookie のみ・HttpOnly）。

---

## 5. トークンの永続保存先（調査と決定）

| 候補 | 追加費用 | 評価 |
| --- | --- | --- |
| Vercel の環境変数 | 0円 | **不可**。変更しても再デプロイするまで反映されず、関数から書き換えられない。 |
| Vercel Blob（Hobby） | 0円（1GB / simple 10,000・advanced 2,000 / 月） | 暗号文の1ファイル保存には使えるが、条件付き書き込みや原子的なロックが無く、更新の競合防止を自前で作る必要がある。今回は採用せず。 |
| Vercel 関数のローカルディスク | 0円 | **不可**。Vercel の関数ファイルシステムは永続しない（ローカル開発のみ `.box-store/` を使用）。 |
| Supabase | 既存 | **今回は新しい保存先として使わない**（方針）。既存の Supabase 設定・データには触れていない。 |
| Upstash Redis（Vercel Marketplace / Free） | 0円（250MB、500K コマンド/月、REST API、クレジットカード不要） | **採用**。1 キーに暗号文を保存し、`SET NX PX` ロック・`GETDEL` が使え、REST（fetch）だけで完結し依存追加も不要。 |

結論: **Upstash Redis に「AES-256-GCM で暗号化した1レコード」を保存する。** Vercel 上で Upstash が未設定の場合、`resolveTokenStore()` は null を返し、Box 連携（接続・保存・自動化すべて）は無効のままになる（画面に未設定項目を表示）。ローカル開発時のみ `.box-store/` に暗号文を保存する（`.gitignore` 済み）。

暗号化の仕様: `v1.<iv 12B base64url>.<tag 16B base64url>.<ciphertext base64url>`。AAD は接続レコード用と OAuth state 用で別文字列。鍵は `BOX_TOKEN_ENCRYPTION_KEY` のみ。鍵を変更すると復号できなくなり、画面は「接続エラー（保存情報を読み取れません）」と再接続を案内する（保存済みデータは消さない）。

---

## 6. テストCSV保存（接続テスト）

`POST /api/box/test-upload` が画面の「テストCSVを保存」で実行する 8 手順:

1. Box の認証状態を確認（`/2.0/users/me`）
2. 保存先フォルダのアクセス権限を確認（`/2.0/folders/{id}` の `permissions.can_upload`）
3. テスト用CSVを生成（`ondotori_box_connection_test.csv`、UTF-8 BOM 付き・CRLF・架空の測定値6行のみ、ファイル先頭にダミーである旨のコメント）
4. Box へアップロード（`POST /api/2.0/files/content`。**常に新規ファイル**。同名が既にあれば Box は 409 を返し、その場合だけ `ondotori_box_connection_test_<UTC時刻>Z.csv` に変えて再試行。既存ファイルは上書きしない）
5. アップロード結果を確認（Box が返したファイル名・サイズ）
6. ファイルIDを取得
7. 保存済みファイルを再取得（`GET /2.0/files/{id}/content`）し、SHA-1 と本文が生成した CSV と完全一致するか検証
8. テスト結果を画面に表示（各手順の成功／失敗／未実行）

- 結果は接続レコードに保存し、「最終バックアップ日時・結果」（現在はテスト保存の結果）として表示する。
- テストファイルの削除は画面の確認ダイアログ（「削除する」）を経たときだけ。API も `confirm: true` を要求し、削除できるのはこのアプリが最後に保存したテストファイルIDのみ。

---

## 7. 設計のみ: 日次自動バックアップ（未有効）

> **v1.3.0 で実装済み。** 実際の実装は `src/server/routes/backup.ts`（日次CSV・重複排除・訂正履歴・保存後検証・Cron）と Box連携画面の「自動バックアップ」セクション。保存先は Box連携画面で選択したフォルダ直下（v1.4.0 以降は `グループ名_機器名_yyyymmdd.csv`。旧 `ondotori_<serial>_<YYYY-MM-DD>.csv` も読み込み・更新対象として扱う）。Supabase は使用しない。以下は当初設計の記録。

### 保存構成

```
Vercel Cron（1日1回・CRON_SECRET で認証）
  → 登録機器（src/lib/deviceStore.ts の機器一覧）ごとに
  → T&D WebStorage から一定期間（既定 14 日。重複取得）の観測データを取得
  → 日付×機器の日次CSVを生成（一時保管: 既存の Supabase は使わず、Upstash の別キー或いは Box の一時フォルダ）
  → Box: /Ondotori Auto Archive/{年}/{月}/daily/{serial}_{YYYYMMDD}.csv へ新規保存
  → 日次状態（最終成功日・取得済み区間・失敗理由）を更新
```

### 要件への対応方針

| 要件 | 方針 |
| --- | --- |
| 1日1回・複数機器・機器ごと保存 | Cron は1本。機器ごとに独立してコミット（1台の失敗で他を止めない）。 |
| 観測日時・精度の保持 | UNIX 秒→JST の `YYYY-MM-DD HH:mm:ss` と API の文字列値をそのまま保持（数値再計算しない）。CSV は UTF-8 BOM・CRLF。 |
| 重複取得で欠測を補完 | 前回取得時刻ではなく「直近 N 日（既定 14 日、機器の最大遅延・WebStorage の保存期間を考慮して調整）」を必ず再取得。差分だけでなく重複を前提にする。 |
| 重複データの検出・再実行で重複保存しない | 一意キーは `(serial, unixtime)`。日次CSVは「その日の全行をソートした内容の SHA-1」を `manifest.json` に記録し、**同一 SHA-1 のファイルはアップロードしない**（Box の同名 409 も既存内容の比較に使う）。再実行はべき等。 |
| 取得漏れの検出 | 機器の記録間隔（`intervalMinutes`）から期待件数を計算し、実際の件数との差・連続欠測区間の開始/終了を `gaps` として manifest に記録。間隔未設定（null）の機器は欠測数を確定値として扱わない。 |
| 保存失敗時の再試行・データ保護 | Box アップロード前に生成物を一時保管（Upstash に 7 日 TTL で暗号化保存、または失敗時は WebStorage から再取得可能な期間内に再実行）。失敗日は `pending` として残し、次回実行時に直近 N 日のウィンドウで自動的に再取得。**Box へ保存できないままデータが消えることはない**（WebStorage 側の保存期間内であれば再取得可能）。 |
| バックアップ履歴 | `GET /api/box/backups`（次期）で日付・機器・成否・件数・欠測数・ファイルID・SHA-1 を返し、取得履歴画面に Box バックアップ欄を追加。 |
| シリーズ別仕様の維持 | 既存の `src/lib/monthsCsv.ts`・`seriesResolve.ts`・`deviceStatus.ts` の判定（TR7 / RTR500B / RTR-500 の記録可否・親機・チャンネル構成・E0〜E3 エラー値）をそのまま使う。 |
| 有効化の条件 | トークン保存先が設定済み・接続済み・保存先フォルダ選擇済み・テスト保存成功、の4条件が揃い、かつ `BOX_AUTO_BACKUP_ENABLED=1` を明示したときだけ Cron を有効化（既定は無効）。 |

### 保存ファイル構成（案）

```
/Ondotori Auto Archive/
  {year}/{month}/
    daily/{serial}_{YYYYMMDD}.csv      日次CSV（1日1機器1ファイル・上書きしない）
    daily/_manifest.json               日付・SHA-1・件数・欠測・BoxファイルID
    monthly/{serial}_{YYYYMM}.csv      月次CSV（日次から生成・日次は削除しない）
    _state.json                        最終成功・失敗・再試行待ち
```

---

## 8. 設計のみ: 月次CSV生成（未有効）

1. 対象年月・対象機器を指定（既存の月次CSV画面と同じ選択 UI を使う）。
2. Box の `daily/_manifest.json` から対象日の日次CSVを列挙し、ダウンロード。
3. `(serial, unixtime)` で重複を除去（同日再取得の重複・タイムゾーン重複）。
4. 観測日時昇順に並べ替え、既存の月次CSV列構成（`src/lib/monthlyCsv.ts` のヘッダー・列順）で1ファイルに統合。
5. 欠測期間（開始・終了・仮定間隔）を一覧化し、CSV 末尾または別ファイル `_gaps.csv` に記録。記録間隔未設定の機器は「欠測数不明」と明記。
6. Box へ `monthly/{serial}_{YYYYMM}.csv` として新規保存（既存があれば版の競合を確認し、上書きは `If-Match` 相当の版確認が取れたときだけ）。
7. 結果にファイルID・件数・対象期間・SHA-1・欠測区間を表示し、手動ダウンロードも用意。
8. **元の日次CSVは削除しない。**

---

## 9. 設計のみ: 既存Excelの月次更新（未有効）

対象例: `神山_東棟給液タンク_2026.xlsx`。シート名は `MM01-MMDD`（例: `1101-1130`, `1001-1031`, `0901-0930`）。列は A=観測日、B〜D=気温（最高・最低・平均）、E〜G=水温（最高・最低・平均）。

1. 対象月のシート名を `MM01`〜`MM末日` の規則で特定（存在しなければ中断して報告。シートを新規作成しない）。
2. 月次CSVから日別の最高・最低・平均を計算（気温・水温ごと。元の桁数は入力値の小数桁を維持）。
3. 該当日付の行を A 列の値で特定。**同じ日付の行があればその行を更新**し、無ければ**行を追加しない**（新規行の挿入が必要な場合は「未反映の日付」として一覧表示し、利用者の確認を得る）。
4. 指定セルに値のみを反映し、書式・数式・結合セル・他列は変更しない（xlsx のセル値書き換えのみ。数式が入っているセルは上書きしない）。
5. 他の月のシートは一切変更しない（対象シートの XML 以外を書き換えないことをハッシュで確認）。
6. 更新前に更新前ファイルを Box の別フォルダ（`_backup/`）へコピーして保存。
7. 更新後の Excel を再読込して検証（対象シートの変更セル数・他シートの不変・開けること）。検証結果はハッシュで記録。
8. 競合防止: 読込時に取得したファイルの `etag` / `sha1` を保持し、アップロード時に Box のファイルバージョン（`If-Match`）が変わっていれば**上書きせず中断**して再読込を促す。複数利用者の変更を上書きしない。
9. 本番 Excel の更新は **テスト用コピーで全検証が完了するまで無効**（`BOX_EXCEL_UPDATE_ENABLED` 未設定で完全停止）。まずはコピー先フォルダに複製して差分レポートだけを出力する。

---

## 10. 設計のみ: 古いバックアップの整理（未有効）

- 保存期間（例: 日次180日・月次無期限）を設定として持ち、対象一覧を画面に表示。
- 削除は利用者が個別に選択し確認したものだけ。Cron での自動削除は行わない。

---

## 11. 既知の制約・未検証（v1.2.0 時点）

- 実在の Box アカウント・Box Developers アプリでの OAuth 取得は、この開発環境に Client ID / Secret が無いため未実施。モックの Box API（token / users/me / folders / items / upload / download / delete / revoke）とモックの Upstash REST で全ルートの動作を自動テスト済み。
- PKCE 併用は Box の仕様（Authorization Code + PKCE 対応）に基づく実装。実アプリでの成功は Vercel Preview で確認する必要がある。
- トークンの暗号化キーを紛失・変更すると再接続が必要（保存済みデータは消えないが復号不能）。
- フォルダ一覧は 1 階層あたり最大 20,000 件（1000 件 × 20 ページ）まで。それを超えるフォルダは一覧が途中で切れる。
- テスト保存は 1 ファイルのみ。複数回実行すると、同名がある場合は時刻付きの名前で増えていく（削除は最後に保存した1件のみ画面から可能）。

---

## v1.4.0 月次CSV・解析用Excel（実装済み）

| 項目 | 内容 |
|---|---|
| 原本の日次CSV | `グループ名_機器名_yyyymmdd.csv`（同名機器は `_シリアル番号` を付ける。使用不可文字は `_` に置換。旧 `ondotori_<serial>_<date>.csv` も検索し、次の更新時に新名称へ移行）。削除・上書き・測定値の書き換えはしない |
| 月次CSV | `グループ名_機器名_yyyymm.csv`（日次CSVから生成。観測日時昇順・`(観測日時, チャンネル名)` で重複除去・欠測日と空欄件数を記録・BOM+CRLF）。既存は Box の新バージョン（`If-Match` で更新競合を検出、旧版は Box が保持） |
| 解析用Excel | `グループ名_機器名_yyyy.xlsx`。先頭シート「解析用」（対象年の全日付、測定項目ごとに 最高・最低・平均の3列、有効値0件の日は空欄）、年月別シート `yyyymm`（A列 観測日時、B列以降 測定項目ごとの列。同名項目は `CH1`,`CH2`…で区別）。1シート 1,048,575 行を超える月は `_2.xlsx` などに分割 |
| 値の扱い | 数値として解釈できる測定値だけ数値セル（小数桁数は列の表示形式に反映）。空欄は空のセル（0にしない）。エラー値は文字列セルで保持し集計から除外 |
| 集計 | 日別 最高＝有効値の最大、最低＝最小、平均＝算術平均（小数4桁で保持）。数式（MAXIFS等）ではなく生成時に計算した値を書き込む（Excel Online・各ビューアで再計算差が出ないことを優先。月次CSVが更新されたら再生成で反映） |
| 保存先 | バックアップ先フォルダ直下に自動作成する `解析用Excel` フォルダ（BOX画面で Box フォルダID を指定して変更可）。保存後に再取得し、バイト数・SHA-256・シート名・行数を照合 |
| 既存Excelの更新 | 初期状態は無効。新規保存で検証一致した Excel ができた後に「既存Excelの更新を有効にする」で有効化（それまでは `update` 指定を 409 で拒否）。更新は Box の新バージョンとして保存し `If-Match` で競合を検出 |
| 状態 | Upstash Redis の `ondotori:analysis:state:v1`（AES-256-GCM・AAD `ondotori-analysis-state-v1`）。日次索引 `ondotori:backup:file:v1:<serial>:<date>` を読み取り専用で参照 |

API: `GET /api/analysis/status`、`POST /api/analysis/monthly`、`POST /api/analysis/excel`、`GET /api/analysis/excel/download`、`POST /api/analysis/excel/save`、`POST /api/analysis/excel/folder`、`POST /api/analysis/update-policy`。


## v1.5.0 ホーム画面の再設計（実装済み）

- ヘッダー: ホーム｜機器管理｜保存データ｜設定｜ログアウト。取得履歴は独立メニューから外し、ホームの折りたたみ「過去の実行履歴」に統合（データと詳細表示は維持）。
- ホーム「月次バックアップ」: STEP1 対象月（初期値は前月・未来は不可）→ STEP2 機器（T&D WebStorage 登録機器。グループ名・機器名・状態、すべて選択/解除）→ STEP3 保存先と「月次バックアップを実行」。実行結果は 保存・確認済み / 要確認 / 失敗 / 未実行 の4状態で表示し、要確認・失敗には「再実行」。
- 実行エンジン: `src/server/routes/monthlyBackup.ts`。1日ごとに `fetchDay` → `processDay`（既存照合・重複検出・補完・原本CSV保存・再取得照合）→ 月の最終日に `buildMonthly`（月次CSV生成・Box保存・再取得照合）→ `recordMonthlyResult`。時間予算で区切り、`{jobId}` で続きから再開。実行中は専用ロック（`ondotori:backup:lock:monthly`）で二重実行を防止。
- 自動回収（日次自動バックアップ）はホームに小さく状態のみ表示（稼働中/停止中・最終回収日時・最終保存結果・未回収/欠測の警告）。有効化・対象機器・実行予定は「設定」画面。
- 保存データ: タブ①「バックアップCSV」（`/api/data/files`・`/api/data/file`・`/api/data/preview`。削除・編集なし）とタブ②「Excel解析」（v1.4.0 の解析用Excelセクションをそのまま配置）。
- 設定: Box設定（v1.2.0 の Box 連携セクション）・自動回収設定（v1.3.0 の自動バックアップセクション）・詳細設定（折りたたみ: システム情報、観測データ・月次CSV出力・月次データ取得・月次アーカイブ・取得履歴へのリンク、API接続診断、機器状態の一括診断）。

## v1.6.0 月次CSVへの継続統合方式（実装済み）

これまで（v1.4.0〜v1.5.0）: 1日ごとに `グループ名_機器名_yyyymmdd.csv`（日次原本CSV）を Box に保存し、あとから月次CSVへまとめていた。月次バックアップを実行すると日次CSVが大量に増えていた。

これから（v1.6.0）: **Boxには原則として機器別・月別のCSVだけを保存する。**

| 項目 | 内容 |
|---|---|
| ファイル名 | `グループ名_機器名_yyyymm.csv`（例: `神山_屋外(机中)_202611.csv`）。グループ名・機器名は T&D WebStorage の登録情報。同名機器は `_シリアル番号` 付き。内部では常にシリアル番号で機器を識別する |
| 日次CSV | 新規作成しない（`processDay` は旧方式の互換として残すだけで、日次自動回収・月次バックアップからは呼び出さない） |
| 統合の単位 | 1日分取得 → その月の月次CSVへ統合（`src/server/routes/monthlyCsv.ts` の `accumulateDay`） |
| 統合の規則 | `(観測日時, チャンネル名)` をキーに重複除去。値が違えば新しい値へ更新し訂正履歴を残す。取得値が空なら既存値を消さない。観測データが0件の日は空の行を作らず、欠測を0にもしない |
| 保存 | 既存ファイルの新バージョン（`If-Match: 更新前のSHA-1`）。412（同時更新）は上書きせず要確認。新規は `409` でも上書きしない |
| 検証 | 保存後に再取得し、件数・観測期間（先頭/末尾の観測日時）・SHA-256・バイト数を照合。一致したときだけ「保存・確認済み」 |
| 失敗時 | 検証に失敗したら、更新前の内容を新しいバージョンとして再保存して旧版へ戻す（`rolledBack`）。Box のバージョン履歴にも旧版が残る。戻せなかった場合は要確認として詳細を表示 |
| 訂正履歴 | 値の訂正があった月だけ `グループ名_機器名_yyyymm_history.csv` に変更前後・取得日時を追記（監査用。観測データのCSVではない） |
| 同時実行防止 | 機器×月ロック `ondotori:backup:lock:mcv:<serial>:<yyyymm>`（Upstash）+ Box の `If-Match` |
| 状態 | `ondotori:backup:monthlycsv:v1`（AES-256-GCM / AAD `ondotori-backup-monthlycsv-v1`）。`ondotori:analysis:state:v1` の月次CSV記録も更新し、保存データ画面・解析用Excelは従来どおりそこを読む |
| 月次バックアップ再実行 | 月次CSVに観測データが無い日＋今月は今日だけを取り込む（`planMissingDates`）。不足分の補完。既存データは重複しない |
| 旧日次CSV | 自動削除しない。`POST /api/data/legacy-check` で月次CSVと内容照合（一致・月次CSVに無い行・値の違い・月次CSVのみの行）。削除は利用者が Box 上で明示的に行う |
| 解析用Excel | 月次CSVから生成（変更なし）。1機器・1年1ファイル、先頭「解析用」シート＋`yyyymm` シート |
| 変えないもの | Supabase 不使用、おんどとり端末の記録設定を変更しない、T&D WebStorage の元データを削除しない、既存 Box OAuth、Upstash、`api/index.ts` 単一関数、追加環境変数なし |

追加・変更した API（すべて `api/index.ts` の内部ルーター経由）

| メソッド | パス | 内容 |
|---|---|---|
| POST | `/api/data/legacy-check` | `{serial, yyyymm}`。旧日次CSV（Boxに残っているもの）と月次CSVの内容照合（読み取りのみ） |
| GET | `/api/data/files` | `monthly`（月次CSV一覧）と `legacyDaily`（旧日次CSVの件数概要）。`daily` 配列は廃止 |
| POST | `/api/monthly-backup/run` | 応答の機器ごとに `dates`（取り込む日）・`dayCursor` を追加。実行内容は「日次CSV保存→月次CSV生成」から「月次CSVへ統合」に変更 |
| POST | `/api/analysis/monthly` | 月次CSVが既にあれば再取得照合のみ（作り直さない）。無ければ旧日次CSVから作る移行経路 |
| POST | `/api/backup/verify` | 月次CSVがある機器は月次CSVの再取得照合で確認する |

## v1.6.1（バックアップ先フォルダ変更の修正）

- 保存先フォルダを選び直したあと、月次バックアップ（日次自動回収・ホームの月次バックアップ）が新しいフォルダではなく
  旧フォルダの月次CSVを見に行き、新しいフォルダへ保存されない不具合を修正しました。
  月次CSVの保存状態に保存先フォルダIDを持たせ、保存先が変わったときは旧フォルダの月次CSVを変更せずに
  同じ内容を新しい保存先へ複製して引き継ぎます（1機器1か月1CSVを維持）。
- 「このフォルダを保存先に設定」は、現在選択しているフォルダIDだけを送信し、サーバーは保存後に
  Upstash Redis から設定を読み直してフォルダIDが一致したときだけ成功を返します。画面はさらに設定を再取得して一致を確認してから成功を表示します。
- フォルダ選択画面に「現在設定されている保存先／現在選択しているフォルダ／選択フォルダのID／書き込み権限」を表示し、保存ボタンに選択中のフォルダ名を表示します。
