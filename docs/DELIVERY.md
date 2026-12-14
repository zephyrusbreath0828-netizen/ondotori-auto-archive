# 納品書 — Ondotori Auto Archive v0.1

T&D WebStorage 公開API 接続テストアプリ
作成日: 2026年12月14日 / バージョン: 0.1.0

---

## 0. 最初にお読みください（重要）

**このアプリは「コード実装完了」と「実機でのAPI接続テスト成功」を分けて扱います。**

| 項目 | 状態 |
| --- | --- |
| ソースコードの実装 | 完了 |
| 型チェック（画面・API） | 完了（エラー0件） |
| 本番ビルド（Vercel用） | 完了 |
| UI表示確認 | 完了（モックデータで表示確認） |
| 公式APIエンドポイントへの到達確認 | 完了（認証エラー応答を確認） |
| **実データの取得（実機接続テスト）** | **未実施** |

理由: 開発環境に御社のAPIキー・ログインID・パスワードが無いためです。
本物の認証情報での接続確認は、Vercelへデプロイ後に「9. API接続テスト手順」で行ってください。
接続が確認できるまで「完成」とは扱わないでください。

---

## 1. 納品物

| ファイル | 内容 |
| --- | --- |
| `ondotori-auto-archive.zip` | アプリのソース一式（GitHubへアップロードする中身） |
| `DELIVERY.md`（本ファイル） | Vercel設定・環境変数・テスト手順・エラー対応・機能一覧 |

ZIPの中身（計34ファイル、100ファイル以内）:

```
api/                 Vercelサーバー側処理（APIキーを扱うのはここだけ）
src/                 画面（React + TypeScript）
index.html / vite.config.ts / tailwind.config.js / postcss.config.js
tsconfig.json / tsconfig.api.json / vercel.json
package.json / .env.example / .gitignore
README.md / docs/DELIVERY.md
```

`node_modules` と `dist`（ビルド成果物）は含めません。Vercelが自動で作成します。

---

## 2. 用意するもの

1. T&D WebStorage の **APIキー**（45文字）— 管理画面の `Account > API KEYの管理` で発行
2. **ログインID**（8文字）と **パスワード**（4〜16文字）
3. **TR-71wb のシリアル番号**（8文字、本体ラベルに記載）
4. GitHub アカウント
5. Vercel アカウント（無料プランで可）

---

## 3. GitHub にアップロードする手順（ブラウザ操作のみ）

1. https://github.com にログイン
2. 右上の **「＋」→「New repository」**
3. **Repository name** に `ondotori-auto-archive`
4. **Private** を選択（社内データを扱うため必ずPrivate）
5. **「Create repository」**
6. 作成後の画面で **「uploading an existing file」** をクリック
7. ZIPを展開し、**中のファイルとフォルダをすべて**ドラッグ＆ドロップ
   - `node_modules` と `dist` はドラッグしない（存在すれば）
   - `.env` は絶対にアップロードしない（`.env.example` のみ可）
8. 下の **「Commit changes」** をクリック

> 補足: `.gitignore` により `.env` はコミット対象外です。APIキーを書いたファイルを
> 作った場合は、アップロード前に必ず削除してください。

---

## 4. Vercel へデプロイする手順

1. https://vercel.com にログイン
2. 右上 **「Add New…」→「Project」**
3. **「Import Git Repository」** に先ほどの `ondotori-auto-archive` が表示される → **「Import」**
   - 表示されない場合は **「Adjust GitHub App Permissions」** から該当リポジトリを許可
4. 設定画面で確認する項目
   - **Framework Preset**: `Vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
   - **Install Command**: `npm install`
5. **「Environment Variables」** を開き、下の5つを1つずつ追加する（`Add` ボタン）
6. 5つ入れ終わったら **「Deploy」** をクリック（1〜3分）
7. **「Congratulations!」** と表示されたら **「Continue to Dashboard」** → 上部のURLを開く

### 環境変数（Vercel → Project Settings → Environment Variables）

| Key | Value に入れるもの | 対象環境 |
| --- | --- | --- |
| `ONDOTORI_API_KEY` | APIキー（45文字） | Production / Preview / Development |
| `ONDOTORI_LOGIN_ID` | WebStorageのログインID（8文字） | 同上 |
| `ONDOTORI_LOGIN_PASS` | WebStorageのパスワード | 同上 |
| `APP_LOGIN_PASSWORD` | アプリのログインパスワード（社内共有・12文字以上推奨） | 同上 |
| `SESSION_SECRET` | ランダムな長い文字列（下記の方法で生成） | 同上 |

- 変数名は **必ず上記のとおり** にしてください（`VITE_` を付けるとブラウザへ公開されます）。
- 値の前後に空白を入れないでください。
- `SESSION_SECRET` は Power Shell やターミナルが無くても、次の方法で作れます:
  https://www.random.org/strings/ で「32」文字・英数字を生成し、そのまま貼り付け。

### 環境変数を後から変更した場合

Vercel → 該当プロジェクト → **「Deployments」** → 最新の右側「…」→ **「Redeploy」**。
再デプロイしないと変更が反映されません。

---

## 5. 初回ログイン

1. 発行されたURL（例: `https://ondotori-auto-archive.vercel.app`）を開く
2. 「社内利用者ログイン」画面で `APP_LOGIN_PASSWORD` の値を入力 → **「ログイン」**
3. セッションは8時間有効。共用PCでは使い終わったら右上 **「ログアウト」** を押す

---

## 6. 画面の見方

- **01 機器設定**: 機器名称、シリアル番号（必須・8文字）、取得開始日時、取得終了日時
  - 「詳細設定（任意）」を開くと、設置場所・CH1名称・CH2名称も入力できます（表示用）
- **02 接続ステータス**: 4項目の確認結果と HTTPステータス / APIエラーコード
- **03 観測データ**: 取得した表（日時の昇順）とCSVボタン

ステータス表示は次の7種類です。

接続待機中 → 接続確認中 → 接続成功 / 接続失敗
データ取得中 → データ取得成功 / データ取得失敗

---

## 7. API接続テスト手順（デプロイ後）

1. シリアル番号を入力（例: `52120001`）
2. **「API接続テスト」** を押す
3. ステータスが「接続確認中」になり、数秒後に結果が出る
4. 4項目がすべて ✓ なら接続成功

| # | 確認項目 | 成功時に表示される内容 |
| --- | --- | --- |
| 1 | サーバー側の認証情報 | 環境変数を読み込んだ旨（値は表示されません） |
| 2 | API認証と機器アクセス | `HTTP 200` と機器名・機種・シリアル |
| 3 | API応答の内容 | チャンネル数と CH1 / CH2 の名称・単位 |
| 4 | 観測データの取得可否 | 直近データの件数 |

うまくいかない場合は「10. エラー対応」を参照してください。

---

## 8. 観測データ取得とCSV

1. 取得開始日時・終了日時を指定（日本時間。最長366日）
2. **「観測データ取得」** を押す
3. 表に「観測日時 / シリアル番号 / 機器名称 / CH1 / CH2」が日時の昇順で表示される
4. **「CSVダウンロード」** を押す

- ファイル名: `ondotori_シリアル番号_YYYYMMDD.csv`（YYYYMMDDは取得開始日）
- 文字コード: **UTF-8（BOM付き）**、改行CRLF — Excelでそのまま開けます
- 画面表示は先頭500件まで。**CSVは取得した全件**を出力します
- `E0`〜`E3` は測定エラー値です（E0 通信エラー / E1 センサー異常 / E2 範囲外・下 / E3 範囲外・上）。数値に置き換えません

---

## 9. エラー対応

画面には「日本語メッセージ + HTTPステータス + APIコード」を表示します。

| 画面の表示 | 原因 | 対処 |
| --- | --- | --- |
| Vercel の環境変数が未設定です | 5つの変数のいずれかが未設定 | Vercelで設定 → Redeploy |
| サーバーのアクセス制御が未設定です | `APP_LOGIN_PASSWORD` / `SESSION_SECRET` が無い | 同上 |
| パスワードが正しくありません | アプリのログインパスワード誤り | 管理者に確認 |
| ログイン試行回数の上限に達しました | 8回/10分を超過 | 10分待って再実行 |
| ログインが必要です | セッション切れ（8時間） | 再ログイン |
| シリアル番号は8文字の英数字で… | 入力形式の誤り | 本体ラベルを確認 |
| APIの認証に失敗しました（HTTP 401） | APIキー／ログインID／パスワードの誤り、または機器へのアクセス権限なし | WebStorage管理画面で再確認。参照専用IDを使う場合は対象機器が共有されているか確認 |
| リクエスト内容がAPIに受け付けられませんでした（HTTP 400） | パラメータ形式の誤り、機器が未登録、認証情報の形式不正 | シリアル番号・期間を確認。解決しない場合はAPIコードを添えてT&Dサポートへ |
| HTTPS以外の通信として拒否されました（HTTP 403） | 公式APIはHTTPS必須 | 通常は発生しません。発生したら設定変更の可能性があるため開発者へ連絡 |
| APIの利用上限（レートリミット）に達しました（HTTP 429） | 短時間の連続実行 | 60秒以上待って再実行（期間を分割して取得） |
| T&D側のサーバーで問題が発生しています（HTTP 503） | T&D側の障害 | 時間をおいて再実行 |
| T&D APIへ接続できませんでした / タイムアウト | ネットワーク遮断 | 時間をおいて再実行。続く場合はVercelのステータスを確認 |
| 指定期間に観測データがありません | 期間内にデータ無し | 期間を広げる。機器の送信設定・電池残量を確認 |
| 取得件数が上限に達しました | 16,000件を超過 | 期間を分割して取得 |

> 公式ドキュメントには「機器未登録」「アクセス権限なし」専用のエラーコードは記載されていません。
> そのため本アプリでは HTTP 400 / 401 とAPIのメッセージをそのまま表示し、上表の対処を示します。

---

## 10. セキュリティ

実装済み:

- APIキーは **Vercelの環境変数のみ**。ブラウザ・localStorage・ログ・画面に出さない
- ブラウザからT&D APIを直接呼ばない（すべて `/api` 経由のサーバー処理）
- 全データAPIはログイン必須（未認証は `401`）
- セッションは **HMAC署名付き HttpOnly Cookie**（`SameSite=Strict`、8時間）
- ログイン試行制限（8回/10分）と、POST時の `Origin` 一致確認（CSRF対策）
- 入力値検証（シリアル8文字、期間の前後関係・366日以内、件数上限）
- `X-Frame-Options: DENY`、`X-Robots-Tag: noindex` などのヘッダー

無料枠での制約（公開前に検討してください）:

1. ログイン試行制限はサーバーレスのメモリ内保持のため、厳密ではありません。
   本番運用では Vercel の **Deployment Protection（Proプラン）** か、
   **Vercel WAF / Upstash Redis** によるレート制限の併用を推奨します。
2. パスワードは1つの共有方式です。利用者別アカウント・監査ログは未実装です。
3. 公開URLを知っていればログイン画面には到達します（データは password 無しでは取得不可）。
   URLを社内に限定したい場合は Deployment Protection の利用を検討してください。

---

## 11. 実装済み機能

- APIキー・ログインID・パスワードのサーバー側管理（環境変数）
- アプリのパスワード認証 / セッション / ログアウト
- 機器設定（機器名称・シリアル番号・取得期間、任意で設置場所・CH名称）
- API接続テスト（認証・機器アクセス・応答内容・データ取得可否の4項目、HTTPコード表示）
- 観測データ取得（期間指定、日時昇順、CH1/CH2、欠損値の非補完）
- 表形式表示（件数・期間・タイムゾーン表示、測定エラー値の強調）
- CSVダウンロード（UTF-8 BOM、`ondotori_シリアル_YYYYMMDD.csv`）
- 日本語エラーメッセージ（認証・権限・未登録・期間・レート・通信・サーバー）
- 入力値検証、レートリミット配慮、セキュリティヘッダー

## 12. 未実装機能（v1.0以降）

- 定期自動取得（Vercel Cron / 外部スケジューラ）
- Supabaseへの保存、月次アーカイブ
- 複数機器の一括取得・登録
- 重複データの自動除去
- 月次統計解析、温度グラフ、病害リスク解析、BerryScan連携

---

## 13. 将来拡張のための構造

| 追加したい機能 | 触る場所 |
| --- | --- |
| 複数機器の登録 | `src/components/DeviceForm.tsx` を配列化、`api/observations.ts` を複数シリアル対応に |
| 定期取得 | `api/_lib/webstorage.ts` の `wsRequest` を再利用し、Vercel Cron用の `api/cron/*.ts` を追加 |
| Supabase保存 | `api/_lib/` に `supabase.ts` を追加し、`observations.ts` から保存処理を呼ぶ |
| グラフ表示 | `ObservationResult.rows` をそのまま入力にできる（`unixtime` + `ch1`/`ch2`） |
| 月次CSV | `src/lib/csv.ts` の `buildObservationCsv` を期間・ファイル名だけ変えて再利用 |

APIの認証・エラー翻訳は `api/_lib/webstorage.ts` に集約しているため、
新しいエンドポイントを足す場合も `wsRequest(path, body)` を呼ぶだけで済みます。

---

## 14. 公式仕様の確認結果

- 認証: リクエストボディの `api-key`(45) / `login-id`(8) / `login-pass`(4〜16)
- メソッド: `POST` + `X-HTTP-Method-Override: GET`、`Content-Type: application/json`
- 使用API: `/v1/devices/current`、`/v1/devices/latest-data`、`/v1/devices/data`
- 期間指定: `unixtime-from` は「より新しい時刻」、`unixtime-to` は「より古い時刻」（排他）
- `data[]` は新しい順 → アプリ側で昇順に並べ替え
- レートリミット: current 10回/120秒、latest-data 60回/60秒、data 20回/60秒

出典: https://ondotori.webstorage.jp/docs/api/ （各APIページ・エラーコード一覧）

---

## 付録A: Vercel で `/api/session` が HTTP 500（`Cannot find module '/var/task/api/...'`）になる場合

### 原因（v0.1.1 で修正済み）
`package.json` の `"type": "module"` により Vercel の Node.js ランタイムは API を **ESM** として実行します。
ESM では相対 import に**ファイル拡張子が必須**です。v0.1.0 は `import ... from './_lib/auth'` のように拡張子なしで
import していたため、Node は `/var/task/api/_lib/auth`（拡張子なし）を探しに行き、`ERR_MODULE_NOT_FOUND`
（= ログの `Cannot find module '/var/task/a...`）で関数の読み込みに失敗し、500 を返していました。
環境変数の未設定が原因ではありません（この段階ではコードが実行されていないため、環境変数は参照されません）。

### 修正内容
| ファイル | 修正 |
|---|---|
| `api/session.ts` / `api/login.ts` / `api/logout.ts` / `api/observations.ts` / `api/test-connection.ts` / `api/_lib/auth.ts` | 相対 import に `.js` 拡張子を付与（例: `'./_lib/auth.js'`） |
| `tsconfig.api.json` | `module` / `moduleResolution` を `NodeNext` に変更（拡張子なし import を型チェックで検出） |
| `vercel.json` | `functions` の対象を `api/*.ts`（直下のハンドラのみ）に限定。`api/_lib/*` を関数として誤登録しない |
| `package.json` | `engines.node` を Vercel が解釈できる `22.x` に変更 |

### 再発防止
`npm run typecheck` が `NodeNext` で検査するため、今後 `./_lib/xxx` のように拡張子なしで import すると
型チェックで失敗します。API を追加するときは必ず `.js` を付けてください。

### 確認手順
1. Vercel で **Redeploy**（環境変数は変更不要）
2. 発行 URL を開く → ログイン画面が表示される（500 にならない）
3. `APP_LOGIN_PASSWORD` の値でログイン → 「02 接続ステータス」まで進める
4. 誤ったパスワードで 401（「パスワードが正しくありません。」）になることを確認

---

## 付録B: `ONDOTORI_LOGIN_ID` / `ONDOTORI_LOGIN_PASS` は省略できない（v0.1.2）

### 結論
T&D おんどとり WebStorage 公開API は **APIキーだけでは認証できません**。`api-key`・`login-id`・`login-pass` の
**3点すべてが必須**です。したがって v0.1.2 でも環境変数チェックは削除していません（削除すると API が必ず 400 を返します）。

### 根拠（公式ドキュメント）
1. [API KEYの取得](https://ondotori.webstorage.jp/docs/api/authentication/auth_apikey.html)
   > API KEYは、公開APIを利用する場合に必要な鍵です。**API KEYとログインID、パスワードを送信することで、各APIを利用できるようになります。**
2. [はじめにお読みください](https://ondotori.webstorage.jp/docs/api/)
   > 取得した**APIキーと利用者ID(もしくは参照専用ID)とパスワード**を使って、ご希望のAPIへアクセスしてください。
   （リクエスト例も `api-key` / `login-id` / `login-pass` の3点を送信している）
3. [現在値の取得 — リクエストパラメータ](https://ondotori.webstorage.jp/docs/api/reference/devices_device.html)

   | パラメータ名 | 型 | 要否 | 説明 |
   |---|---|---|---|
   | api-key | string(45文字) | **必須** | 取得済みのAPI KEY |
   | login-id | string(8文字) | **必須** | 利用者ID。参照専用IDでも可。 |
   | login-pass | string(4~16文字) | **必須** | 上記利用者IDに対するパスワード。 |

4. [エラーコード一覧](https://ondotori.webstorage.jp/docs/api/errorcodes.html)
   - `400` … パラメータの**不足・形式違い**
   - `401` … 「指定された**API KEY、ログインID、パスワードのいずれか**に間違いがある場合」

### 実測（サンドボックスから公式APIへリクエスト）
| 送信内容 | 結果 |
|---|---|
| `api-key` のみ（login-id / login-pass なし） | `HTTP 400`（パラメータ不足） |
| `api-key` + `login-id` のみ | `HTTP 400`（パラメータ不足） |
| 3点すべて（ダミー値） | `HTTP 400`（形式検証が認証より先に走るため、偽の鍵では401に到達しない） |

→ **`api-key` だけの構成では、いかなる場合もデータは取得できません。**

### 何を設定すればよいか
- `ONDOTORI_LOGIN_ID` … WebStorage の**利用者ID（8文字）**。参照専用ID（8文字）でも可。
- `ONDOTORI_LOGIN_PASS` … その**利用者IDに対するパスワード（4〜16文字）**。
- ※ `APP_LOGIN_PASSWORD`（このアプリのログインパスワード）とは**別物**です。混同に注意。
- 参照専用IDを使う場合、WebStorage 管理画面で参照専用IDを発行し、対象機器の参照権限を付与しておく必要があります。

### v0.1.2 で追加した診断
環境変数が「未設定」なのか「形式違い」なのかを画面に表示するようにしました（**値は表示しません**。文字数のみ）。

| 変数 | 期待する形式 |
|---|---|
| `ONDOTORI_API_KEY` | 45文字 |
| `ONDOTORI_LOGIN_ID` | 8文字 |
| `ONDOTORI_LOGIN_PASS` | 4〜16文字 |

空白・改行の混入（コピー時の事故）も検出します。形式が合わないまま送信すると API は `400` を返し、
原因が分かりにくくなるため、送信前に弾いています。
