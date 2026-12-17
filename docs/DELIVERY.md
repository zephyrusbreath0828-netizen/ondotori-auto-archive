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
| `api/session.ts` / `api/observations.ts` / `api/test-connection.ts` / `api/_lib/auth.ts` | 相対 import に `.js` 拡張子を付与（例: `'./_lib/auth.js'`） |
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

---

# v1.0.0 — 月次観測データ自動取得・アーカイブ

## 付録C: 初期設定（プログラミング初心者向け・画面名つき）

> 既存の `APP_LOGIN_PASSWORD` / `SESSION_SECRET` / `ONDOTORI_API_KEY` / `ONDOTORI_LOGIN_ID` /
> `ONDOTORI_LOGIN_PASS` は**そのまま使えます。再入力は不要**です。追加するのは下の3つだけです。

### C-1. Supabase プロジェクトを作る
1. https://supabase.com を開き、**Start your project**（または **Sign in**）でログイン
2. **New project** を押す
3. **Organization** を選び、**Project name** に `ondotori-archive` と入力
4. **Database Password** を決めて入力（この値は後で使いませんが、必ず控えてください）
5. **Region** で `Northeast Asia (Tokyo)` を選ぶ
6. **Create new project** を押し、2〜3分待つ

### C-2. テーブルを作る
1. 左メニューの **SQL Editor** を開く
2. **New query** を押す
3. 納品した `supabase/schema.sql` の中身を**全部**貼り付ける
4. 右下の **Run** を押す（`Success. No rows returned` が出ればOK）
5. 左メニューの **Table Editor** で `devices` / `observations` / `archive_jobs` / `archive_job_devices` の4つを確認

作成されるテーブル:

| テーブル | 役割 |
|---|---|
| `devices` | 機器（名称・シリアル・設置場所・CH名称・有効/無効） |
| `observations` | 観測データ。`(device_id, observed_at)` に一意制約 → 再取得しても重複しない |
| `archive_jobs` | 取得処理の履歴（対象年月・状態・合計件数） |
| `archive_job_devices` | 機器ごとの結果（取得/保存件数・エラー・再開位置） |

`schema.sql` は RLS を有効にし、**ポリシーを1つも作らない**ため、ブラウザ（anonキー）からは
一切読み書きできません。サーバー側の Service Role Key だけがアクセスします。

### C-3. Supabase の2つの値を控える
1. 左下の **Project Settings**（歯車）→ **API**
2. **Project URL**（`https://xxxx.supabase.co`）→ これが `SUPABASE_URL`
3. **Project API keys** の **service_role** の **Reveal** を押してコピー → これが `SUPABASE_SERVICE_ROLE_KEY`

> `anon` / `public` キーは使いません。**service_role は絶対に公開しないでください。**

### C-4. Vercel に環境変数を追加する
1. Vercel のプロジェクト → **Settings** → **Environment Variables**
2. 次の3つを **Add New**（Key / Value を入力し、Environment は **Production / Preview / Development** すべてにチェック）

| Key | Value |
|---|---|
| `SUPABASE_URL` | C-3 の Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | C-3 の service_role キー |
| `CRON_SECRET` | 32文字以上のランダムな文字列（例: パスワード管理アプリで生成） |

3. **Save** を押す
4. **Deployments** タブ → 一番上の **⋯** → **Redeploy**（環境変数は再デプロイで反映されます）

### C-5. Cron（自動実行）の設定
`vercel.json` に設定済みなので、**C-4 の Redeploy だけで登録されます**。

| パス | スケジュール（UTC） | 日本時間 | 役割 |
|---|---|---|---|
| `/api/cron/monthly` | `0 0 1 * *` | 毎月1日 09:00〜09:59 | 前月分を自動取得 |
| `/api/cron/resume` | `0 3 * * *` | 毎日 12:00〜12:59 | 中断した処理の再開（保険） |

- 登録確認: Vercel → プロジェクト → **Settings** → **Cron Jobs**
- Hobby プランは「1日1回まで／実行時刻は±59分ずれる」制約があります。**遅れて実行されても、
  実行時点の日本時間から前月を計算する**ため、対象月がずれることはありません。
- **公開URLを開いただけでは実行されません。** `CRON_SECRET` の Bearer 認証が無いリクエストは 401 を返します。

### C-6. GitHub への更新
1. 修正版ZIPを展開し、変更ファイルをリポジトリへ上書き（`api/` `src/` `supabase/` `vercel.json` `package.json` `docs/`）
2. コミットメッセージ例: `v1.0.0 monthly archive`
3. **v0.1.2 に戻したい場合**は、GitHub の **Releases** で `v0.1.2` タグを付けておくか、
   `git revert` でこのコミットを打ち消します。

### C-7. 手動テスト（デプロイ後）
1. 発行URLを開き、`APP_LOGIN_PASSWORD` でログイン
2. **機器管理** → 「機器名称」「シリアル番号」を入れて **登録する**（2〜5台）
   - 先に **接続テスト** で成功した機器は「この機器を登録する」でそのまま登録できます
3. **月次データ取得** → 対象年・対象月（前月）→ **月次データ取得開始**
4. 進行状況が「完了」になり、取得件数・保存件数が出ることを確認
5. もう一度同じ月で実行 → **保存件数が増えない**（重複しない）ことを確認
6. **月次アーカイブ** → 件数表示 → **CSVダウンロード**（Excelで文字化けしないこと）
7. **取得履歴** に実行結果が残ることを確認

### C-8. 自動実行のテスト
ターミナル（Windows は PowerShell）で、`CRON_SECRET` を実際の値に置き換えて実行します。

```
curl -H "Authorization: Bearer <CRON_SECRET>" "https://<あなたのドメイン>/api/cron/monthly?dryRun=1"
```

`{"ok":true,"data":{"dryRun":true,"target":{"year":2026,"month":11,...}}}` のように
**対象年月だけ**が返れば、認証とスケジュール設定は正常です（APIは呼びません）。

実際に取得まで試す場合は `?dryRun=1` を外します。実行結果は Vercel の
**Logs**（Functions）と、画面の **取得履歴** の両方で確認できます。

> **注意**: 実際の定期実行（毎月1日の自動起動）は、この環境では確認できていません。
> Cron の初回実行は翌月1日です。それまでは上記の手動実行で動作を確認してください。

### C-9. つまずいたとき
| 症状 | 確認すること |
|---|---|
| 画面に「Supabase の設定が完了していません」 | `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` を入れて **Redeploy** したか |
| 「テーブルが存在しません」 | C-2 の SQL を実行したか（SQL Editor の Run） |
| `permission denied` | `schema.sql` を再実行（RLS と権限を再設定） |
| 自動取得が動かない | Settings → Cron Jobs に2件あるか / `CRON_SECRET` が Production にあるか |
| 401（Cron） | `Authorization: Bearer` の値が `CRON_SECRET` と一致しているか |
| データが0件 | 対象月に機器が送信していたか / シリアルが正しいか / `time_diff` の設定 |
| 一部失敗 | 取得履歴 → **失敗N台を再実行**（失敗した機器だけ再実行します） |

## v1.0.0 の実装範囲

| 区分 | 内容 |
|---|---|
| 追加API | `/api/devices`（GET/POST/PATCH）、`/api/archive`（GET: `action=summary|jobs|rows` / POST: `action=run|retry`）、`/api/cron/monthly` `/resume` |
| 追加画面 | ホーム / 月次データ取得 / 月次アーカイブ / 機器管理 / 取得履歴（接続テストは既存UIを維持） |
| 取得方式 | 7日単位ではなく**月全体を1リクエスト**（上限65,535件）。上限に達した場合のみ、返ってきた最古時刻を次の終端にして古い方向へ分割（取りこぼしなし） |
| 境界対策 | 月初の1時間前〜月末の1時間後を重複取得し、保存時に対象月 [start, end) でフィルタ |
| 重複防止 | `observations(device_id, observed_at)` の一意制約 + `on_conflict` UPSERT。再実行しても件数は増えない |
| 二重起動防止 | 実行中（pending/running）の同一対象年月は DB の部分一意インデックスで拒否し、既存ジョブを返す |
| 時間制限対策 | 1回の呼び出しに時間予算（既定50秒）を設け、超えたら `cursor_to` を保存して中断。画面はポーリングで継続、Cron は自己呼び出し＋毎日の再開Cronで継続 |
| レート制限対策 | `/devices/data` 呼び出しの間隔を3.2秒以上空ける（20回/60秒）。429 は15秒待って1回再試行 |
| タイムゾーン | すべて JST で月初を計算（`Date.UTC(y, m-1, 1) - 9h`）。保存は UTC、表示は JST |

---

## 付録D. Serverless Functions を12個以下に統合（v1.0.0 / developブランチ）

### D-1. 発生していたエラー

```
Build Failed
No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan.
```

Vercel は `api/` 配下の「`_` で始まらない .ts ファイル」を1つずつ関数として数えます。`_lib/` は共有コードなので数えられません。v1.0.0 は **13個**で上限を1つ超えていました（この修正は develop ブランチにのみ適用し、main / backup-v1.0.0 は変更しません）。

### D-2. 統合前 → 統合後

| 統合前（13個・上限超過） | 統合後（7個） |
|---|---|
| `api/login.ts` + `api/logout.ts` + `api/session.ts` | **`api/session.ts`**（GET=状態 / POST=ログイン / DELETE=ログアウト） |
| `api/archive/summary.ts` + `run.ts` + `retry.ts` + `jobs.ts` + `rows.ts` | **`api/archive.ts`**（GET: `action=summary｜jobs｜rows` / POST: `action=run｜retry`） |
| `api/test-connection.ts` | `api/test-connection.ts`（変更なし） |
| `api/observations.ts` | `api/observations.ts`（変更なし） |
| `api/devices.ts` | `api/devices.ts`（変更なし） |
| `api/cron/monthly.ts` / `api/cron/resume.ts` | 変更なし（利用者操作と混同しないため分離を維持） |

### D-3. 新しいURL

| 用途 | 変更前 | 変更後 |
|---|---|---|
| セッション確認 | `GET /api/session` | `GET /api/session`（同じ） |
| ログイン | `POST /api/login` | `POST /api/session` |
| ログアウト | `POST /api/logout` | `DELETE /api/session` |
| 集計 | `GET /api/archive/summary` | `GET /api/archive?action=summary` |
| 取得履歴 | `GET /api/archive/jobs` | `GET /api/archive?action=jobs` |
| 明細（CSV） | `GET /api/archive/rows` | `GET /api/archive?action=rows` |
| 月次取得 | `POST /api/archive/run` | `POST /api/archive?action=run` |
| 再実行 | `POST /api/archive/retry` | `POST /api/archive?action=retry` |
| 自動取得（Cron） | `GET /api/cron/monthly` | 変更なし |
| 自動取得の再開 | `GET /api/cron/resume` | 変更なし |

画面側（`src/lib/api.ts`）はすべて新しいURLへ更新済みです。

### D-4. 統合しても変えていないもの

- `requireSession()`（HMAC署名Cookie検証・8時間・SameSite=Strict）
- POST/PATCH/DELETE の `Origin` と `Host` 一致検証（403）
- ログイン試行制限（8回/10分・同一IP）
- `CRON_SECRET` の `Authorization: Bearer` 検証（不一致は401、未設定は503）
- Supabase の Service Role Key はサーバー側のみ。ブラウザには一切返さない
- 月次取得ロジック・CSV生成・機器管理・観測データ取得（`/api/observations` は無変更）

Cron は利用者のセッションCookieでは実行できません（Bearer ヘッダのみ）。逆に管理APIは `CRON_SECRET` では実行できません（セッション必須）。両者は別経路のままです。

---

## 付録E. Serverless Function を 1 個に統合（v1.0.0 / developブランチ）

### E-1. なぜ 7 個でも失敗したか

前回の統合で 7 個に減らしても同じエラーが出ていました。Vercel は `api/` 配下の `.ts` を機械的に数えるため、**develop 側に旧ファイルが1つでも残っていると数が増えます**（例: `api/archive/` を消し忘れると +5、`api/cron/` で +2）。数を「減らす」発想では再発します。今回は **数えるものが 1 個しかない構造**に変えました。

### E-2. 統合後の構成

| 統合前（7個） | 統合後（1個） |
|---|---|
| `api/session.ts` / `api/devices.ts` / `api/observations.ts` / `api/test-connection.ts` / `api/archive.ts` / `api/cron/monthly.ts` / `api/cron/resume.ts` | **`api/[...path].ts`（唯一のFunction）** |
| `api/_lib/*`（8ファイル） | `src/server/lib/*` へ移動（Functionとして数えられない場所） |
| — | `src/server/router.ts`（経路表と振り分け） |
| — | `src/server/routes/{session,devices,webstorage,archive,cron}.ts` |

`api/` に残るファイルは `[...path].ts` 1つだけです。`src/server/**` は Vite のビルド対象外（`tsconfig.json` の `exclude`）で、Function としても数えられません。

### E-3. URL は変更なし（フロントエンド修正不要）

| 用途 | パス | メソッド |
|---|---|---|
| セッション状態 | `/api/session` | GET |
| ログイン | `/api/session`（互換: `/api/login`） | POST |
| ログアウト | `/api/session`（互換: `/api/logout`） | DELETE |
| 接続テスト | `/api/test-connection` | POST |
| 観測データ | `/api/observations` | POST |
| 機器管理 | `/api/devices`（互換: `/api/devices` のみ） | GET / POST / PATCH |
| 集計 | `/api/archive?action=summary`（互換: `/api/archive/summary`） | GET |
| 取得履歴 | `/api/archive?action=jobs`（互換: `/api/archive/jobs`） | GET |
| 明細（CSV） | `/api/archive?action=rows`（互換: `/api/archive/rows`） | GET |
| 月次取得 | `/api/archive?action=run`（互換: `/api/archive/run`） | POST |
| 再実行 | `/api/archive?action=retry`（互換: `/api/archive/retry`） | POST |
| 自動取得 | `/api/cron/monthly` | GET（Bearer必須） |
| 再開の保険 | `/api/cron/resume` | GET（Bearer必須） |
| 疎通確認 | `/api/health` | GET |

catch-all 方式なので**パスの書き換えが起きず**、`req.query.path` に実際のセグメントが入ります。旧URLも経路表の別名として登録済みのため、フロントエンドの版が混在しても 404 になりません（`src/lib/api.ts` は現行URLのまま変更していません）。

### E-4. vercel.json

```json
"functions": { "api/*.ts": { "maxDuration": 300 } }
```

- Hobby の最大実行時間は 300 秒（公式: Vercel Functions Limits）。月次取得の時間予算 50 秒＋自己呼び出しに十分な余裕があります。
- `memory` は指定していません。Hobby は 2GB 固定のため、指定しても意味がありません。
- `crons` は `/api/cron/monthly`（`0 0 1 * *`）と `/api/cron/resume`（`0 3 * * *`）のまま変更なし。

### E-5. セキュリティ（経路ごとに分離）

| 経路 | 認証 | 未認証時 |
|---|---|---|
| `/api/session` GET | なし（状態のみ返す。値は含めない） | 200 |
| `/api/session` POST/DELETE | パスワード / Cookie | 401 / 200 |
| `/api/devices` `/api/archive` | セッションCookie（＋書き込みは Origin 一致） | 401 / 403 |
| `/api/observations` `/api/test-connection` | セッションCookie | 401 |
| `/api/cron/*` | `Authorization: Bearer $CRON_SECRET` **のみ** | 401（未設定なら503） |

Cron は Cookie では実行できず、管理APIは CRON_SECRET では実行できません。関数が1つになっても認証の入口は経路ごとに独立しています。

### E-6. 万一 catch-all が解決されない場合

`api/[...path].ts` が Function として認識されない環境では、`api/[...path].ts` を `api/index.ts` に改名し、`vercel.json` に次を追加してください（この場合パスは `req.query.original` で受けます）。

```json
"rewrites": [
  { "source": "/api/:path*", "destination": "/api/index?original=:path*" },
  { "source": "/((?!api/).*)", "destination": "/index.html" }
]
```

---

## 付録F. 単一関数の入口を `api/index.ts` に変更（developブランチ）

### F-1. `api/[...path].ts` をそのまま使わなかった理由

`[...path]` というブラケット記法の catch-all は **Next.js のルーティング規約**です。本プロジェクトは Vite 構成なので、Vercel は `api/` 配下のファイル名を**そのままパスとして扱います**。つまり `api/[...path].ts` は `/api/[...path]` という1本のURLになり、`/api/session` も `/api/cron/monthly` も到達しません（デプロイは通っても全APIが404になります）。

Vercel の公式ドキュメント（Functions / Node.js ランタイム）も、`api/` 直下に**単一のエントリーポイント**を置き、**rewrites で関連パスをその関数へ送る**構成を推奨しています。

> "Vercel creates a separate function for each supported source file in the root `api/` directory. ... define a single `fetch` handler that receives requests for all HTTP methods and routes them by URL pathname. Keep shared utilities and route modules outside `api/` and import them from your function entry point."
> — [Vercel Docs: Node.js runtime](https://vercel.com/docs/functions/runtimes/node-js)

そのため入口だけ `api/index.ts` に変更し、**ルーター本体（`src/server/router.ts`）と経路表はそのまま**使います。要件「統合APIの入口を維持」は、`/api/*` の全リクエストを1関数で受ける構成として維持しています（ファイル名のみ変更）。

### F-2. vercel.json の変更点

```json
"functions": { "api/index.ts": { "maxDuration": 300 } },
"rewrites": [
  { "source": "/api/:path*", "destination": "/api/index?path=:path*" },
  { "source": "/((?!api/).*)", "destination": "/index.html" }
]
```

- `/api/:path*` → `/api/index?path=:path*` により、`/api/session` は `path=session`、`/api/cron/monthly` は `path=cron/monthly` として単一関数に届きます。
- SPA 用 rewrite は `api/` を除外したまま（API が index.html に吸われない）。
- `crons` の2件（`/api/cron/monthly`、`/api/cron/resume`）は**変更なし**。Cron も同じ rewrite を通ります。
- `memory` は指定しません（Hobby は 2GB 固定）。

### F-3. 削除対象ファイル（GitHub 上で明示的に消す）

| # | パス | 移行先 |
|---|---|---|
| 1 | `api/login.ts` | `src/server/routes/session.ts`（経路表 `/login`） |
| 2 | `api/logout.ts` | 同上（`/logout`） |
| 3 | `api/session.ts` | 同上（`/session`） |
| 4 | `api/devices.ts` | `src/server/routes/devices.ts` |
| 5 | `api/observations.ts` | `src/server/routes/webstorage.ts` |
| 6 | `api/test-connection.ts` | 同上 |
| 7 | `api/archive.ts` | `src/server/routes/archive.ts` |
| 8 | `api/archive/summary.ts` | 同上（`/archive/summary`・`?action=summary`） |
| 9 | `api/archive/jobs.ts` | 同上 |
| 10 | `api/archive/rows.ts` | 同上 |
| 11 | `api/archive/run.ts` | 同上 |
| 12 | `api/archive/retry.ts` | 同上 |
| 13 | `api/cron/monthly.ts` | `src/server/routes/cron.ts` |
| 14 | `api/cron/resume.ts` | 同上 |
| 15 | `api/_lib/*`（8ファイル） | `src/server/lib/*`（ロジック無変更） |
| 16 | `api/[...path].ts` | `api/index.ts`（名称変更） |

削除後に `api/` に残るのは **`api/index.ts` の1ファイルだけ**です。

### F-4. GitHub 上で確実に削除する手順

ローカルで消しても、コミットに含まれなければ GitHub には残ります。**`git rm` を使う**のが確実です（作業ツリーから消すだけでなく、削除をインデックスに記録します）。

```bash
cd ~/ondotori-auto-archive
git checkout develop
git pull origin develop

bash scripts/purge-legacy-api.sh ~/ondotori-auto-archive
```

手動で行う場合:

```bash
git rm -f api/login.ts api/logout.ts api/session.ts api/devices.ts \
          api/observations.ts api/test-connection.ts api/archive.ts \
          api/archive/summary.ts api/archive/jobs.ts api/archive/rows.ts \
          api/archive/run.ts api/archive/retry.ts \
          api/cron/monthly.ts api/cron/resume.ts
git rm -r -f api/_lib api/archive api/cron
git rm -f "api/[...path].ts"
git commit -m "chore(develop): remove legacy API entry points"
git push origin develop
```

push 後に GitHub 側で残っていないか確認:

```bash
gh api repos/{owner}/{repo}/contents/api?ref=develop --jq '.[].name'
# => index.ts だけが返ればOK

gh api repos/{owner}/{repo}/contents/api/cron?ref=develop   # 404 なら削除済み
gh api repos/{owner}/{repo}/contents/api/_lib?ref=develop   # 404 なら削除済み
```

Web UI で消す場合は、`api/` の各ファイルを開いて「Delete file」→ develop にコミット、を繰り返します（`api/archive/`・`api/cron/`・`api/_lib/` の各ファイルも同様）。ディレクトリごと消す操作は Web UI には無いため、ファイル単位で消してください。

### F-5. 確認コマンド

```bash
find api -name '*.ts' | sort          # api/index.ts のみ
find api -name '*.ts' | wc -l         # 1
npm run typecheck && npm run build    # どちらも成功
```

Vercel のビルドログでは `api/index` の1関数だけがビルドされ、`No more than 12 Serverless Functions` は解消します。

---

## 付録G. v1.1.0 月次CSV出力（developブランチ）

### G-1. 何ができるようになったか

指定した月（例: 2026年11月）の観測データを、機器ごとに1つのCSVへまとめてダウンロードできます。
サーバーは月全体を一度に取らず、**7日以下の区間に分けて順番に取得**し、画面側で結合します。

| 機能 | 内容 |
|---|---|
| 年月指定 | 2026年11月のように年・月を選ぶ（日本時間の月初00:00〜翌月初00:00） |
| 自動分割 | 7日ごとに分割。境界は前後1時間を重複取得してから重複除去する |
| 件数上限対応 | 1区間が65,535件に達したら、返ってきた最古時刻より前を追加取得（最大6頁） |
| 結合 | CH1/CH2整理 → 観測日時統一 → 重複除去 → 時系列ソート → 対象月外除外 → 欠測検出 |
| 完全性表示 | 開始/終了日時・件数・重複除去件数・欠測件数・理論件数・成功/不完全/失敗 |
| ダウンロード | 機器別CSV／全機器ZIP／過去月の再取得／失敗した機器だけ再実行 |

### G-2. 機器情報の保存先（データベース不使用）

v1.1.0 は **ブラウザの localStorage** に保存します。サーバーの一時ファイル領域は使いません。

- 保存キー: `ondotori.monthlyDevices.v1`
- 項目: 機器名称 / シリアル番号（8文字）/ 設置場所 / CH1名称 / CH2名称 / 記録間隔（分）/ 有効・無効
- 端末を変えるときは「JSON保存」で書き出し、「読み込み」で取り込み（2〜5台を想定）
- サーバーへ送るのは**シリアル番号のみ**。機器名称などは画面側でCSVに埋め込みます

Supabase は v1.1.0 の必須機能から外しました（既存の「月次アーカイブ」「取得履歴」はそのまま残しています）。

### G-3. APIの使い方（公式仕様に準拠）

`POST https://api.webstorage.jp/v1/devices/data`、ヘッダは既存実装（`X-HTTP-Method-Override: GET`）を再利用。

| パラメータ | 値 |
|---|---|
| `remote-serial` | シリアル番号 |
| `unixtime-from` | 区間の開始（UNIX秒） |
| `unixtime-to` | 区間の終了（UNIX秒・排他） |
| `number` | 65535 |
| `type` | `json` |

返却は新しい順のため、サーバー側で古い順に並べ替えて返します。
レートリミット（データ取得 20回/60秒）に配慮し、画面は1区間ごとに**3.4秒待って**次の区間を要求します。

### G-4. 完全性の判定（取得失敗と欠測を区別）

| 状態 | 条件 | 表示 |
|---|---|---|
| 成功 | 全区分が上限未満で完走し、欠測なし | 成功（緑） |
| 不完全 | ①API件数上限で取得が途中終了 ②欠測が1か所以上 | 不完全（黄）＋理由 |
| 失敗 | 通信・認証エラー、または0件 | 失敗（赤）＋理由 |

- 「理論件数」は記録間隔から算出（1分・30日＝43,200件／31日＝44,640件）。**一致しないだけでは失敗としません**（開始時刻や機器設定で変わるため）。
- 件数上限による途中終了は `complete=false` として別カウントし、欠測件数とは混ぜていません。
- 不完全なデータは「完全な月次アーカイブ」として扱いません。ZIP一括ダウンロードには**成功した機器だけ**を収録します。

### G-5. CSV仕様

| 項目 | 内容 |
|---|---|
| ファイル名 | `ondotori_シリアル番号_YYYY_MM.csv` |
| 列 | 観測日時 / シリアル番号 / 機器名称 / CH1温度 / CH2温度 |
| 文字コード | UTF-8（BOM付き） |
| 改行 | CRLF |
| 日時 | 日本時間 `YYYY/MM/DD HH:mm` |
| E0〜E3 | 機器エラー値のため空欄（件数は画面に表示） |

Excelで開いたときに日本語の列名が化けないことをBOM付きで担保しています。
（サンドボックスでは生成文字列のバイト列まで確認しましたが、**Excel実機での表示は未検証**です。）

### G-6. 操作手順（はじめての方へ）

1. ログイン後、上部タブの **「月次CSV出力」** をクリックします。
2. **「機器を追加」** を押し、機器名称・シリアル番号（例 `52120001`）・設置場所・CH1/CH2名称・記録間隔（1分なら `1`）を入力して「保存」。2〜5台分繰り返します。
3. 対象年・対象月を選びます（初期値は前月）。
4. 取得したい機器の左のチェックを外し、**「月次データを取得してCSVを作成」** を押します。1台あたり約20〜40秒が目安です。
5. 下の表に結果が出ます。各行の **「CSV」** で個別ダウンロード、右上の **「全機器をまとめてZIPでダウンロード」** で一括取得。
6. 失敗・不完全な行は **「再実行」** を押すと、その機器だけ取り直します。

### G-7. エラー対応

| 症状 | 原因 | 対処 |
|---|---|---|
| 「認証情報が不足しています」 | Vercel の環境変数未設定 | `ONDOTORI_API_KEY` / `ONDOTORI_LOGIN_ID` / `ONDOTORI_LOGIN_PASS` を登録して再デプロイ |
| 「APIの利用上限に達しました」 | 短時間の連続実行 | 60秒待って再実行（画面は3.4秒間隔で自動調整） |
| 「観測データが0件でした」 | シリアル誤り／記録停止 | 接続テストで機器を確認。記録間隔と電池残量も確認 |
| 「不完全（欠測あり）」 | 機器の通信断・記録停止 | 機器側を確認。欠測は正常データの欠落としてCSVに空きとして現れます |
| 「不完全（件数上限）」 | 1区間が65,535件超（1秒記録など） | そのままCSV出力可。必要なら記録間隔を見直し |
| ZIPが空になる | 成功した機器が0台 | 個別に「再実行」してから再度ZIP |

### G-8. 未実装（意図的に見送った機能）

| 機能 | 状態 |
|---|---|
| 本番用 Cron による自動取得 | **無効**（`vercel.json` から `crons` を削除）。保存先が未確定のため、自動取得だけを完了扱いにしない |
| Supabase への保存 | v1.1.0 の必須機能から除外（コードは残置） |
| メール自動送信 | 未実装。件名 `Ondotori Monthly Archive YYYY-MM` 等の仕様のみ納品書に記録 |
| メール送信の認証情報 | 要求していません（APIキー等は未取得） |
| SharePoint / Power Automate 連携 | 未実装（CSVを手動保存する運用） |

### G-9. 変更ファイル一覧（v1.1.0）

| 種別 | パス |
|---|---|
| 新規 | `src/views/MonthlyCsvView.tsx`（月次CSV出力タブ） |
| 新規 | `src/lib/monthlyChunks.ts`（分割・結合・重複除去・欠測検出・CSV生成） |
| 新規 | `src/lib/deviceStore.ts`（localStorage の機器リスト） |
| 新規 | `src/lib/zip.ts`（無圧縮ZIP生成・ライブラリ追加なし） |
| 新規 | `src/server/routes/monthly.ts`（`POST /api/monthly/chunk`） |
| 新規 | `scripts/backup-develop-v1.0.0.sh` / `scripts/apply-develop-v1.1.0.sh` |
| 変更 | `src/types.ts`（v1.1.0 の型を追加） |
| 変更 | `src/lib/api.ts`（`monthlyChunk` を追加） |
| 変更 | `src/server/router.ts`（`/monthly/chunk` を経路表へ追加） |
| 変更 | `src/server/lib/validate.ts`（`parseMonthlyChunkInput` を追加） |
| 変更 | `src/components/Tabs.tsx`（「月次CSV出力」タブ） |
| 変更 | `src/App.tsx`（タブ追加・v1.1.0 表記・Supabase案内の緩和） |
| 変更 | `vercel.json`（`crons` を削除＝本番Cron無効） |
| 変更 | `package.json` / `package-lock.json`（1.1.0） |

**削除ファイル: なし**（v1.0.0 の機能・APIはすべて維持。Serverless Functions は `api/index.ts` の1個のまま）。

### G-10. Vercel Preview での確認手順

1. develop に push すると Preview が自動で作成されます。
2. Preview のURLを開き、`APP_LOGIN_PASSWORD` でログイン。
3. 「接続テスト」タブでシリアルを入れて **接続成功** を確認（既存機能の維持確認）。
4. 「月次CSV出力」タブ → 機器を追加 → 前月を選んで実行。
5. 表の「成功」と件数を確認 → CSV / ZIP をダウンロード。
6. CSVをExcelで開き、列名（観測日時・シリアル番号・機器名称・CH1温度・CH2温度）が文字化けしないことを確認。
7. ブラウザの開発者ツール → Network で `POST /api/monthly/chunk` が 200 を返すことを確認。

---

## 付録H v1.1.1 — WebStorage登録機器の選択と稼働状態

### H-1 何が変わったか（v1.1.0 → v1.1.1）

| 項目 | v1.1.0 | v1.1.1 |
|---|---|---|
| 機器の指定 | シリアル番号を手入力 | 登録機器のプルダウンから選択（「機器名（型番／シリアル番号）」） |
| 選択数 | 1台以上（チェックボックス） | 1台／複数台／全選択／選択解除 |
| 登録機器の一覧 | 手入力のみ | WebStorage から取得（「機器一覧を更新」）＋初期候補3台＋手動追加 |
| 初期候補 | なし | アッケシソ／トマト／給液タンク（TR-71wb） |
| 稼働状態 | なし | 正常／注意／停止疑い／不明（現在値の最終更新と記録データの最終日時を別表示） |
| 記録間隔 | 1分固定の数値入力 | 1・2・5・10・15・30・60分／その他／**未設定**。未設定なら欠測は算定しない |
| 機種 | 固定（TR-71wb） | 機種フィールドを追加。TR-71wb のみ取得対象、他機種は登録のみ（自動追加しない） |
| 保存先 | localStorage（v1） | localStorage（v2、v1から自動移行）。DB・サーバー保存なし |
| CSV列名 | CH1温度／CH2温度 | CH1（気温）／CH2（水温）のようにCH名称を反映 |

### H-2 公式APIに「登録機器一覧」はあるか（確認結果）

**あります。** 公式API「現在値の取得」（`POST /v1/devices/current`）は `remote-serial` も `base-serial` も省略すると、
**登録されている全機器の情報**を返します（公式仕様のリクエスト例「1．全ての機器情報を取得する場合」）。

参照: https://ondotori.webstorage.jp/docs/api/reference/devices_device.html

- 取得できる項目: `serial`（8文字）, `model`, `name`, `group.name`, `unixtime`, `battery`, `rssi`, `channel[]`（名称・単位・最新値）
- レートリミット: **10回/120秒**（`/devices/current`）
- `latest-data` は **60回/60秒**、`data` は20回/60秒。上限は**APIごとに別々**に数えられます。
- スクレイピング・非公開APIは使用していません。実装は `src/server/routes/monthlyDevices.ts` の1経路のみ。

実装したエンドポイント（Functions は `api/index.ts` の1個のまま、内部ルーターで振り分け）:

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/monthly/registered` | 登録機器一覧（`/devices/current` をシリアル指定なしで1回呼ぶ） |
| POST | `/api/monthly/status` | `{ serials: [...] }`（最大10台）→ `/devices/current` 1回＋機器ごとに `/devices/latest-data` を1.2秒間隔 |

取得に失敗した場合、画面は**既存の候補をそのまま残します**（`mergeRegisteredDevices` を呼ばない）。

### H-3 稼働状態の判定ルール

「現在値の最終更新（`unixtime`）」と「記録データの最終日時（`latest-data` の最新 `unixtime`）」は**別の列**として表示します。

| 状態 | 条件（記録間隔 `i` 分が設定されている場合のみ判定） |
|---|---|
| 正常 | 最終更新からの遅延 ≦ max(2×i, 20分) |
| 注意 | 遅延 ≦ max(12×i, 6時間) |
| 停止疑い | 上記を超える（24時間超は常に停止疑い） |
| 不明 | 記録間隔が未設定／機器が見つからない／状態未取得／個別取得エラー |

- 記録間隔が未設定の機器は、**時間差だけで正常・異常を断定しません**（「不明」＋理由を表示）。
- 初期登録した更新時刻は固定表示しません。状態は「状態を更新」を押したときのAPI応答のみで決まります。未確認なら「—」。
- `/devices/current` は 10回/120秒のため、画面側で**20秒のクールダウン**を入れています。

### H-4 保存場所と保存範囲（データベース不使用）

| 項目 | 内容 |
|---|---|
| 保存先 | ブラウザの localStorage |
| キー | `ondotori.monthlyDevices.v2`（機器リスト）、`ondotori.monthlyStatus.v1`（稼働状態の最終確認キャッシュ） |
| 保存される内容 | 機器名称・シリアル番号・機種・設置グループ・CH1/CH2名称・記録間隔・有効/無効 |
| 保存されない内容 | 観測データそのもの（CSVはブラウザで生成し、ダウンロードのみ） |
| 同期 | **されません。** 別のPC・別のブラウザ・シークレットウィンドウには引き継がれません |
| 移行 | 「機器管理」→「JSON保存」で書き出し、別端末で「JSON読み込み」 |
| 消えるとき | ブラウザのサイトデータ削除、別ドメインでの表示、端末の初期化 |

シリアル番号を一意の識別子として扱い、**同じシリアル番号の重複登録はできません**（保存時・JSON読み込み時の両方で排除）。
v1.1.0 の保存データ（`ondotori.monthlyDevices.v1`）がある場合は、初回表示時に自動で移行します。

### H-5 初期候補（Supabase 不要）

| 機器名 | シリアル番号 | 設置グループ | CH1 | CH2 | 記録間隔 |
|---|---|---|---|---|---|
| アッケシソ | 5234177B | 木沢 | 気温 | 水温 | 10分 |
| トマト | 5234177E | 木沢 | 気温 | 地温 | 未設定 |
| 給液タンク | 5234177C | 神山東棟 | 気温 | 水温 | 未設定 |

初回表示時（localStorage が空のとき）だけ登録されます。機器名称・設置場所・CH名称・記録間隔は後から「機器管理」で編集できます。

### H-6 月次CSV出力の操作順序（初心者向け）

1. ログイン → 上部タブ **「月次CSV出力」**
2. **01 対象年月**：年 → 月 を選ぶ（初期値は前月）
3. **02 機器を選択**：プルダウンから「アッケシソ（TR-71wb／5234177B）」などを選び **「対象に追加」**
   - まとめて選ぶときは **「全機器を選択」**、やめるときは **「選択解除」**
   - 選んだ機器の「最終更新」「更新状況」は **「状態を更新」** を押すと最新になります（20秒以内の連続実行はできません）
   - 候補をWebStorageと突き合わせるときは **「機器一覧を更新」**
4. **03 取得の実行**：**「月次データを取得してCSVを作成」**（1台あたり約20〜40秒）
5. **04 取得結果**：結果（成功／不完全／失敗）、レコード数、重複除去、欠測、理論値を確認
6. 各行の **「CSV」**、または **「全機器をまとめてZIPでダウンロード」**（成功した機器のみ収録）

失敗した機器があっても、他の機器の結果は消えません。失敗した行だけ **「再実行」** できます。

### H-7 欠測とAPI上限の区別

| 表示 | 意味 |
|---|---|
| 欠測「算定不可」 | 記録間隔が未設定。欠測件数を確定値として出さない（0件とも言わない） |
| 欠測「N件（Mか所）」 | 記録間隔から算出した欠測。機器側の記録停止・通信断の可能性 |
| 結果「不完全」＋「APIの件数上限により…」 | 1区間65,535件の上限で取得が途中終了。**実際の欠測とは別の理由** |
| 理論値「—」 | 記録間隔が未設定 |

ZIPに収録するのは `status === 'ok'` の機器のみです。

### H-8 変更ファイル一覧（v1.1.1）

| 種別 | パス | 変更理由 |
|---|---|---|
| 新規 | `src/lib/models.ts` | 機種カタログ（TR-71wb のみ対応、他機種は将来追加用に保持） |
| 新規 | `src/lib/deviceStatus.ts` | 稼働状態の判定・記録間隔の推定（純粋関数） |
| 新規 | `src/server/routes/monthlyDevices.ts` | 登録機器一覧（GET）と稼働状態（POST）のAPI |
| 新規 | `src/components/SupabaseDevices.tsx` | 旧「機器管理」のSupabase連携部分を退避（月次アーカイブ用に維持） |
| 新規 | `scripts/backup-develop-v1.1.0.sh` | v1.1.0 コードの退避ブランチ作成 |
| 新規 | `scripts/apply-develop-v1.1.1.sh` | develop だけに反映するスクリプト |
| 変更 | `src/types.ts` | `MonthlyDevice` に model/source/lastSyncAt と `intervalMinutes: number \| null`、状態系の型、欠測の null 許容 |
| 変更 | `src/lib/deviceStore.ts` | localStorage v2・初期候補・重複禁止・v1移行・API一覧のマージ・状態キャッシュ |
| 変更 | `src/lib/monthlyChunks.ts` | 記録間隔 null に対応（欠測を算定しない）、CSV列名へCH名称を反映 |
| 変更 | `src/lib/api.ts` | `registeredDevices` / `deviceStatus` を追加 |
| 変更 | `src/server/router.ts` | `/monthly/registered` `/monthly/status` を追加 |
| 変更 | `src/views/MonthlyCsvView.tsx` | 操作順序を年→月→機器→実行に再構成、プルダウン選択・全選択・状態表示 |
| 変更 | `src/views/DevicesView.tsx` | localStorage ベースの機器管理（一覧・追加・編集・有効無効・削除・状態・一覧更新） |
| 変更 | `src/views/ConnectionTestView.tsx` | 登録機器プルダウンを追加（シリアル入力は残置＝未登録機器の調査用） |
| 変更 | `src/App.tsx` | v1.1.1 表記、機器管理へ Supabase 設定状態を渡す |
| 変更 | `package.json` / `package-lock.json` | 1.1.1 |
| 変更 | `docs/DELIVERY.md` | 本付録H |

**削除したファイル: なし。** Functions は `api/index.ts` の1個（上限12個以下）。生成ファイル数 62。

### H-9 将来の機種拡張（TR-71nw / TR-72wb / RTR502B / RTR503B / RTR-576）

`src/lib/models.ts` の `MODELS` に定義済みで、`supported: false` のため**取得対象には自動追加されません**。
追加手順は、(1) APIの応答（`channel` の構成・`type` の要否）を実機で確認、(2) CSVの列定義を機種別に決める、
(3) `supported` を `true` にし、`monthlyChunks.ts` のCSV生成を機種別に分岐、(4) 検証後に develop へ反映、の順です。

### H-10 未検証事項（v1.1.1）

- Vercel Preview へのデプロイ成否（この環境からはデプロイできません）
- 実T&D APIでの `/devices/current` 全件取得、`/devices/latest-data` の応答（実キーなし）
- 実機器3台（5234177B/5234177E/5234177C）の登録・稼働状態表示
- Excel 実機でのCSV文字化け確認（UTF-8 BOMのみ担保）
- ブラウザ実機でのlocalStorage保存・JSON移行（Node上でのロジック検証のみ）
- Cron の実発火（本番Cronは無効のまま）

---

## 付録I. v1.1.1 シリーズ統合（TR7・RTR500B・RTR-500）

### I-1. 公式APIの対応範囲（2026-12 時点の公式仕様）

| API | 対象機種（公式仕様の記載） | 本アプリでの利用 |
|---|---|---|
| `POST /v1/devices/current` | TR7A2/7A, TR-7nw/wb/wf, TR4A, RTR500B(HTTPS/FTP), RTR-500, TR32B | 登録機器一覧・現在値（全機種） |
| `POST /v1/devices/latest-data` | TR7A2/7A, TR-7nw/wb/wf, TR4A, TR32B | 記録データの最終日時（TR7のみ） |
| `POST /v1/devices/data` | TR7A2/7A, TR-7nw/wb/wf, TR4A, TR32B | 月次CSV（TR7のみ） |

出典: 現在値 https://ondotori.webstorage.jp/docs/api/reference/devices_device.html ／
データ https://ondotori.webstorage.jp/docs/api/reference/devices_data.html ／
直近データ https://ondotori.webstorage.jp/docs/api/reference/devices_latest-data.html

このため **RTR500B／RTR-500 シリーズは「登録・選択・現在値の表示」はできるが、月次CSVは作成しない**。
`src/lib/models.ts` の `data: 'supported' | 'unsupported'` で機種ごとに管理し、
実機で取得を確認できた機種だけ `'supported'` に変更する（機器登録対応とは別項目）。

### I-2. 初期登録20台

TR7シリーズ5台（アッケシソ／トマト／給液タンク／中3／屋外(机中)）、
RTR500Bシリーズ11台（親機 RTR500BM 52A308CF・RTR500BW 585822AC、子機9台）、
RTR-500シリーズ4台（RTR-576 52C42093、RTR-574 3台）。

- 52C42093 は「tomato1」と「tomato」の2行で提示されたが、**実体は1台**のため1件だけ登録し、
  機器名は `tomato1`、補足に「別名 tomato」を保持する（重複登録禁止の条件）。
- 親機と子機の対応は指定情報に含まれていないため初期値は未設定。`/devices/current` の
  `baseunit` から自動で関連付けられる（1台の子機に複数の親機を保持できる）。
- 最終更新日時・通信状態は初期値として固定しない（未取得は「—」「状態不明」）。

### I-3. データ構造（localStorage `ondotori.monthlyDevices.v3`）

`MonthlyDevice` に `series`（tr7/rtr500b/rtr500/other）、`role`（logger/base）、
`parents: {serial, model}[]`、`channels: {key, label, unit}[]` を追加。
v2 / v1 の `ch1Name` / `ch2Name` は読み込み時に `channels` へ移行する。同一シリアルは1件に統合。

### I-4. CSV仕様

列は `観測日時, 機器名, シリアル番号, 型番, CH1 <表示名> (<単位>), CH2 …`。
チャンネル数は機種に追従（RTR502B=1列、TR-72wb/RTR503B=2列、RTR-576=3列）。
UTF-8 BOM・CRLF・JST `YYYY/MM/DD HH:mm`。ファイル名 `ondotori_<シリアル>_YYYY_MM.csv`。

### I-5. 通信状態（5分類）

`正常更新 / 更新遅延 / 通信エラー / 停止疑い / 状態不明`。
記録間隔が未設定なら「状態不明」（時間差で断定しない）。
`通信エラー` は API 失敗または計測エラー値 E0〜E3 を受信した場合。
親機は計測値を持たないため判定せず「状態不明（親機）」。
通信エラーの機器も一覧から自動削除しない。

### I-6. 検証結果（サンドボックス）

- `npm run typecheck` 0エラー、`vite build` 成功（`index-6LrU1xgG.js` 273.70 kB / CSS 24.42 kB）
- ロジック検証 14/14 PASS（初期20台・シリーズ分類・親機除外・機種別CH・取得対応・重複拒否・
  編集時のCH追従・複数親機の統合・名称非上書き・旧JSON移行・CSV列/単位・1ch機種・欠測/E値・状態5分類）
- 未検証: 実T&D API（`/devices/current` の全件応答、`/devices/data` の実データ）、
  実機20台の状態表示、Vercel Preview デプロイ、Excel での表示、ブラウザ実機の localStorage。

---

## 付録J. v1.1.2 ホーム画面の接続確認・観測データ表示

### J-1. 変更の目的

「接続テスト」タブでシリアル番号を指定しないと観測データを見られなかったため、
ホーム画面で「シリーズ選択 → デバイス選択 → 接続確認・データ表示」まで完結できるようにした。
ホームの表示順は ①シリーズ ②デバイス ③接続確認 ④接続状態 ⑤最新値 ⑥グラフ ⑦一覧。

### J-2. API（新規エンドポイントは追加していない）

| 用途 | 使用API | サーバー側の処理 |
|---|---|---|
| 接続確認・機器情報・現在値 | `POST /api/monthly/status` | `/devices/current`（認証）＋対象機種のみ `/devices/latest-data` |
| グラフ・一覧・CSV用データ | `POST /api/monthly/chunk` | `/devices/data` を7日以下の区間で取得 |

接続テストと同じ `readCredentials()` / `wsRequest()` を通るため、認証情報の扱いは共通。
Serverless Function は `api/index.ts` の1個のまま（統合ルーター再利用）。

### J-3. シリーズ所属の判定（RTR）

RTR502B / RTR503B / RTR-576 / RTR-574 は RTR500B と RTR-500 の両一覧に登場するため、
子機の型番では所属を決めない。`src/lib/seriesResolve.ts` が

1. `parents[]` の親機型番（RTR500BM / RTR500BW → RTR500B、RTR-500系 → RTR-500）
2. 親機が未設定なら、同じシリアルの登録機器の型番
3. どちらも不明なら機種カタログの分類（画面に「親機未設定」を表示）

の順で判定する。同じ子機が複数親機に現れてもシリアルで1台に統合し、関連付けは保持する。

### J-4. 新規・変更ファイル

| 種別 | パス | 理由 |
|---|---|---|
| 追加 | `src/lib/seriesResolve.ts` | 親機型番ベースのシリーズ判定・グループ化 |
| 追加 | `src/lib/homeStore.ts` | 前回選択の保存・復元（削除/無効は解除）・期間プリセット |
| 追加 | `src/lib/periodFetch.ts` | 任意期間を7日分割で取得（planChunks/mergeMonthlyPoints 再利用） |
| 追加 | `src/components/TimeSeriesChart.tsx` | SVG時系列グラフ（多ch・間引き・ホバー） |
| 追加 | `src/components/DevicePicker.tsx` | シリーズ選択・検索・状態/最終更新つき機器一覧 |
| 追加 | `src/components/LatestValues.tsx` | 最新観測値カード |
| 追加 | `src/components/ObservationDataTable.tsx` | 観測データ一覧（新しい順・上限付き） |
| 変更 | `src/views/HomeView.tsx` | 上記①〜⑦の構成へ全面更新（既存アーカイブ状況は折りたたみで維持） |
| 変更 | `src/views/MonthlyCsvView.tsx` | `initialSerial` を受け取り機器を引き継ぐ |
| 変更 | `src/views/ConnectionTestView.tsx` | 機器選択をシリーズ別 optgroup 化（診断機能は維持） |
| 変更 | `src/App.tsx` | v1.1.2 表記・ホーム→月次CSVのシリアル引き継ぎ |
| 変更 | `package.json` | version 1.1.2 |
| 追加 | `scripts/apply-develop-v1.1.2.sh` | develop限定の適用（main/backup保護・関数数・型/ビルド検証） |

### J-5. 接続状態の表示区分

| 状態 | 画面表示 |
|---|---|
| API接続成功 | 「API接続成功」＋最新値・グラフ・一覧 |
| 成功・データなし | 「APIには接続できましたが、指定期間の観測データがありません。」＋期間変更の案内 |
| 接続失敗 | 「API接続に失敗しました。」＋エラー種別/HTTP/APIコード＋再試行 |
| 通信停止疑い | 「機器のデータ更新が停止している可能性があります。」＋最終更新日時 |
| 未対応機種 | 「この機種の観測データ取得機能は現在未対応です。」＋機器情報（現在値・最終更新） |

失敗時も機器名称・シリアル・型番・接続状態を表示し、過去の取得値は表示しない（混同防止）。

### J-6. 検証（サンドボックス）

`npm run typecheck` 0エラー、`npm run build` 成功。ロジック検証は Node で実施（シリーズ判定・
選択復元・分割取得・CSV列）。実T&D API、実機、Vercel Preview、Excel、ブラウザ実機は未検証。


---

## 付録K. v1.1.3 手動診断（一斉診断・表示中の診断・個別診断）

### K-1. 目的と基本方針

登録済み機器の「API接続状態」「通信状態」「観測データ取得可否」を、利用者が任意のタイミングで確認できるようにした。
アプリ起動時・タブ表示時には**一切APIを呼ばない**（自動診断なし）。一覧は保存済みの前回診断結果を表示するだけで、
「全機器を一斉診断」「表示中の機器を診断」「各行の診断」を押したときだけリクエストを送る。

### K-2. 画面（タブ「診断」）

- 01 診断の実行: シリーズ絞り込み（すべて／TR7／RTR500B／RTR-500／その他）＋検索（機器名・型番・シリアル・設置場所・親機）
- 実行ボタン: 「全機器を一斉診断」（絞り込みに関係なく有効な全機器）／「表示中の機器を診断」（絞り込み後の有効機器）／「診断を中止」
- 進捗: 「診断中: 5／19台」「成功: 4台」「失敗: 1台」「未診断: N台」、進捗バー、経過時間、送信中のシリアル、
  レートリミット待機中の残り秒数
- 02 診断結果一覧: シリーズ／機器名／型番／シリアル番号／親機名／最終診断日時／API接続状態／通信状態／観測データ取得可否／診断ボタン
- 03 診断の範囲と注意（月次CSVとの分離、RTRの親機・子機の扱い、推定間隔の明示）

一覧の状態には「前回診断結果」のバッジを付け、最終診断日時を併記する。過去の結果を現在の通信状態として表示しない。

### K-3. 判定

| 区分 | 値 | 判定方法 |
|---|---|---|
| API接続状態 | 成功／失敗／未確認 | サーバー経由の `/devices/current`（＋対応機種は `/devices/latest-data`）が成功したか。未診断は「未確認」 |
| 通信状態 | 正常更新／更新遅延／通信エラー／停止疑い／不明 | 現在値の最終測定時刻（無ければ記録データ最終日時）と記録間隔から判定。E0〜E3 は通信エラー。24時間超は停止疑い。親機・間隔不明は「不明」 |
| 観測データ取得可否 | 取得可能／過去データ取得可能／データなし／取得失敗／API未対応／未確認 | 直近データ0件のときは直近7日→31日の順に少量取得して確認。0件でも過去にあれば「過去データ取得可能」 |

- 記録間隔が未設定の機器は、直近データの時刻差から推定した間隔を使用し、画面に「推定」と明記する。
- 推定もできない場合は、24時間以上の遅れのみ「停止疑い」とし、それ以外は「不明」（推測で正常と断定しない）。
- 親機（RTR500BM/W、RTR-500B など）は計測値を持たないため「不明」「API未対応」と表示する。
- 過去データ確認が失敗した場合は「取得失敗」ではなく「未確認」とし、取得不可と断定しない。

### K-4. 実行制御

- 同時に扱う機器は最大2台（1リクエストあたり最大2シリアル）。
- `/devices/current` の利用制限（10回/120秒）と `/devices/data`（20回/60秒）をブラウザ側のスライディングウィンドウで監視し、
  超過しそうな場合は待機する（待機中も画面操作は可能）。
- 1台ごとに結果を保存するため、一部の機器が失敗しても他の機器の結果と操作は維持される。
- 中止時は未実行の機器を「未診断」として扱い、既存の診断結果は消去しない。
- 実行中は診断ボタン・一斉診断・表示中診断を無効化し、二重実行を防ぐ（`startDiagnosis()` が false を返す）。
- セッション切れ・認証情報不足を検出した場合は、全機器が失敗するため以降を中止して理由を表示する。

### K-5. 保存

- キー: `ondotori.diagnosis.v1`（最大200件、最終診断日時の新しい順）
- 保存項目: シリアル番号・最終診断日時（UNIX秒）・API接続状態・通信状態・取得可否・エラー種別・エラー内容・判定理由・取得詳細
- APIキー、ログインID、パスワード、セッションCookieは保存しない。
- 保存先はブラウザのみ（別PC・別ブラウザへ同期されない）。画面に「保存済みの診断結果を消去」を用意。

### K-6. 追加・変更ファイル

| 種別 | パス | 理由 |
|---|---|---|
| 追加 | `src/lib/diagnosis.ts` | 判定（通信状態・取得可否）・絞り込み・2台分割・集計の純粋ロジック |
| 追加 | `src/lib/diagnosisStore.ts` | 診断結果のlocalStorage保存（検証・上限・購読） |
| 追加 | `src/lib/diagnosisRunner.ts` | 2台ずつ実行・レート制限待機・中止・二重実行防止・進捗通知 |
| 追加 | `src/views/DiagnosisView.tsx` | 診断タブ（実行・進捗・一覧・注意） |
| 追加 | `src/components/DiagnosisTable.tsx` | 一覧（10列・レスポンシブ・行ごとの診断ボタン） |
| 追加 | `scripts/apply-develop-v1.1.3.sh` | develop限定の適用スクリプト |
| 変更 | `src/types.ts` | 診断結果の型（`DiagnosisRecord` ほか） |
| 変更 | `src/components/Tabs.tsx` | 「診断」タブを追加 |
| 変更 | `src/App.tsx` | 診断タブの描画、v1.1.3 表記 |
| 変更 | `src/views/HomeView.tsx` | v1.1.3 表記、「全機器の診断へ」ボタン |
| 変更 | `package.json` | version 1.1.3 |
| 変更 | `docs/DELIVERY.md` | 本付録K |

- Serverless Functions は `api/index.ts` の1個のまま（新しいAPIエンドポイントは追加していない）。
- 既存のログイン認証・セッション・接続テスト・ホームの観測データ表示・シリーズ絞り込み・月次CSV・ZIP・機器管理は変更せず維持。

### K-7. 検証結果

- `npm run typecheck`: 0エラー
- `npm run build`: 成功
- 純粋ロジックのNode検証: 25件すべてPASS（通信状態5分類、推定間隔、24時間ルール、取得可否6分類、
  過去データ確認の失敗時の扱い、シリーズ分類、検索、2台分割、集計）

### K-8. 未検証（実環境が必要）

- Vercel Preview へのデプロイ、実T&D APIでの一斉診断（19〜20台）の完走時間
- 実機での `/devices/latest-data` 応答（RTRが対象外であることの実測）
- ブラウザ実機での localStorage 復元、モバイル表示、中止操作の体感
- レートリミット待機の実測（20台で約2分程度の待機が発生する見込み）

---

## 付録L. v1.1.4 ホーム画面統合・データ取得可否フィルター・デバイス選択型UI

### L-1. 目的と基本方針

- ホーム画面を操作の中心に置く。診断結果で機器を絞り込み、選択した機器に対してデータ取得・CSV出力を実行する。
- ヘッダーに分散していた月次関連機能をホーム画面の操作パネルへ移す。
- 既存の一斉診断・個別診断・観測データ取得・月次CSV・ZIP・機器管理の処理は削除しない。
- アプリ起動時に自動診断は実行しない（v1.1.3 の方針を維持）。
- 新しいAPIエンドポイントは追加しない（`api/index.ts` の1個のまま）。

### L-2. ヘッダーメニュー

| 変更 | 内容 |
|---|---|
| 表示する | ホーム / 機器管理 / 取得履歴 |
| ヘッダーから外す | 月次CSV出力 / 月次データ取得 / 月次アーカイブ / 接続テスト |
| 維持する | 上記4画面のコードと処理は残し、ホームの操作パネルから開く（ホーム配下の画面として表示し、上部に「← ホームへ戻る」を出す） |

接続テストの機能は、診断（API接続・通信状態・取得可否）と観測データ取得に統合した。
画面自体は「接続テスト（詳細診断）」として残しており、ホームの取得結果から開ける。

### L-3. ホーム画面の構成

| エリア | 内容 |
|---|---|
| 01 デバイス検索・フィルター | シリーズ／データ取得可否／通信状態／検索（機器名・型番・シリアル）。組み合わせ可 |
| 02 デバイス一覧 | 選択チェックボックス・シリーズ・機器名称・型番・シリアル番号・通信状態・データ取得可否・最終診断日時・個別診断ボタン。診断前でも全機器を表示（未診断と明示） |
| 03 操作パネル | 選択した機器に対する 月次CSV出力／観測データ表示／月次データ取得／月次アーカイブ／選択解除 |
| 04 観測データ表示 | 選択中の機器から表示対象を選び、期間（24時間／7日／30日／任意）で取得（既存処理をそのまま使用） |
| 05〜08 | 接続状態と取得結果・最新観測データ・グラフ・観測データ一覧（v1.1.3 の表示を維持） |

### L-4. フィルター仕様

| フィルター | 選択肢 | 判定 |
|---|---|---|
| シリーズ | すべて／TR7シリーズ／RTR500Bシリーズ／RTR-500シリーズ | 親機の型番から決めた所属（v1.1.2 の判定）と一致するか |
| データ取得可否 | すべて／取得可能／過去データのみ／取得失敗／データなし／未診断／未確認／未対応 | 保存済み診断結果の `data` と一致するか。診断結果がない機器は「未診断」 |
| 通信状態 | すべて／正常／更新遅延／通信エラー／停止疑い／不明 | 保存済み診断結果の `health` と一致するか。未診断の機器はどの状態にも一致しない |
| 検索 | 機器名・型番・シリアル番号（＋設置場所・親機名も対象） | 部分一致（大文字小文字を区別しない） |

- フィルター変更時にAPIは呼ばない（`selectDevices()` は保存済み診断結果だけを参照する）。
- 各選択肢には該当台数を併記する。
- 仕様の選択肢に加えて「未確認」（診断済みだが取得可否を確定できなかった機器）と「停止疑い」（通信状態）を用意した。
  除外すると該当機器が一覧から辿れなくなるため。

### L-5. デバイス一覧

- 列: 選択チェックボックス／シリーズ／機器名称（設置場所・記録間隔を併記）／型番／シリアル番号／通信状態／データ取得可否／最終診断日時／個別診断。
- 状態は保存済みの前回診断結果を表示し、判定理由をツールチップと2行の補足で示す。
- 未診断の機器は「未診断」と表示し、一覧からは消さない。無効な機器はチェックボックスと診断ボタンを無効化する。
- ヘッダーのチェックボックスで「表示中の機器をすべて選択／解除」。

### L-6. 操作パネルと実行制御

- 選択した機器の台数と、そのうちデータ取得対象（親機・無効を除く）の台数を表示する。
- 月次CSV出力は対象年月を選ぶ画面へ進み、選択したシリアルを引き継ぐ（`MonthlyCsvView` の `initialSerials`）。
- 診断は「全機器／表示中の機器／選択した機器／行ごとの個別診断」の4通り。同時2台・レート制限待機・中止・二重実行防止は v1.1.3 のまま。
- 操作パネル・一覧の操作はAPIを呼ばない。APIを呼ぶのは診断ボタンと「観測データを取得」だけ。

### L-7. 追加・変更ファイル

| 種別 | パス | 理由 |
|---|---|---|
| 追加 | `src/lib/deviceFilter.ts` | フィルター判定・組み合わせ・台数集計・操作対象判定（純粋関数） |
| 追加 | `src/lib/filterStore.ts` | 絞り込み条件のlocalStorage保存（キー `ondotori.homeFilters.v1`） |
| 追加 | `src/components/HomeDeviceTable.tsx` | 選択チェックボックス付きデバイス一覧（9列） |
| 追加 | `scripts/apply-develop-v1.1.4.sh` | develop限定の適用スクリプト（version・必須ファイルを検証） |
| 変更 | `src/views/HomeView.tsx` | フィルター・一覧・操作パネルを統合し、操作の中心に変更 |
| 変更 | `src/components/Tabs.tsx` | ヘッダーを3項目に整理し、非表示画面をホーム配下として扱う |
| 変更 | `src/App.tsx` | ホーム配下の画面の戻り導線、複数シリアルの引き継ぎ、v1.1.4 表記 |
| 変更 | `src/views/MonthlyCsvView.tsx` | 複数シリアルの引き継ぎ（`initialSerials`、`initialSerial` は互換のため維持） |
| 変更 | `src/lib/diagnosisRunner.ts` | 実行スコープに `selected`（選択した機器）を追加 |
| 変更 | `package.json` | version 1.1.4 |
| 変更 | `docs/DELIVERY.md` | 本付録L |

- 削除したファイルはない。`src/views/DiagnosisView.tsx`・`src/components/DiagnosisTable.tsx`・
  `src/views/ConnectionTestView.tsx` などはコードを残したまま、ヘッダーから外して別経路に置いている。
- 保存キーは追加のみ（`ondotori.homeFilters.v1`）。既存キー（`ondotori.monthlyDevices.v3` ほか）は変更していない。
- 保存するのはシリーズ・データ取得可否・通信状態・検索語だけ。APIキー・パスワード・セッション情報は保存しない。

### L-8. 検証結果

- `npm run typecheck`: 0エラー（画面・API の両方）
- `npm run build`: 成功（`dist/assets/index-1nGDqTIK.css` 27.03 kB / `index-pCYFfeV5.js` 335.94 kB・gzip 95.89 kB）
- 純粋ロジックのNode検証: 37件PASS（データ取得可否の各判定、通信状態の判定、4条件の組み合わせ、
  台数集計の整合、操作対象の判定、選択の整合、診断判定の回帰）

### L-9. 未検証（実環境が必要）

- Vercel Preview へのデプロイと表示確認
- 実T&D APIでの一斉診断（20台）の完走時間、レート制限待機の実測
- ブラウザ実機での絞り込み条件・診断結果の復元、モバイル表示、複数機器のCSV引き継ぎ
- 実機での `/devices/latest-data` 応答（RTRが対象外であることの実測）

### L-10. developへの適用

```bash
cd ~/ondotori-auto-archive
git checkout develop && git pull --ff-only
bash scripts/apply-develop-v1.1.4.sh ~/ondotori-auto-archive ~/Downloads/ondotori-auto-archive-v1.1.4.zip
git push origin develop
```

スクリプトは develop 以外・未コミット変更・version不一致・必須ファイル欠落・関数数超過・型/ビルド失敗で中止する。

---

# 付録M v1.1.4 追加仕様（デバイス一覧の表示制御・複合フィルタリング）実装メモ

## M-1 追加された仕様と実装箇所

| 追加仕様 | 実装 |
|---|---|
| シリーズ／通信状態／データ取得可否／選択状態／検索の5条件を組み合わせ | `src/lib/deviceFilter.ts` の `scopeDevices` → `selectDevices`。条件はAND結合 |
| 表示切替ボタン（すべて表示・取得可能のみ・通信正常のみ・選択済みのみ・非表示機器も表示・リセット） | `HomeView.tsx` 01エリアの「表示切替」行（`showAllDevices` / `applyQuick` / `resetFilters`） |
| 機器ごとの通常表示／通常非表示 | `MonthlyDevice.visibleByDefault`（`src/types.ts`）、`deviceStore.ts` の `setVisibleByDefault` / `normaliseDevice`、`DevicesView.tsx` の設定欄と行ボタン |
| 件数表示（登録・表示・選択・非表示） | `HomeView.tsx` 上部の4つの指標（`Metric`） |
| 選択状態をフィルター変更後も維持 | 選択IDは `App.tsx` の `homeSelection` に保持（画面移動でも維持）。フィルターは選択IDを変更しない |
| 診断対象の区別（全機器／表示中／選択／個別） | `diagnosisRunner.ts` の `RunScope`（`all` / `filtered` / `selected` / `single`）。`全機器` は通常非表示も含む有効機器 |
| 診断結果更新時の一覧更新・選択維持 | `diagnosisStore` の購読（`useSyncExternalStore`）で再描画。選択IDは別stateのため解除されない |
| 古い診断結果を現在の状態として誤表示しない | `isStaleRecord`（24時間超）で「24時間以上前の結果」を注意表示。列見出しは「最終診断日時」 |
| 未診断を取得不可としない | `DataFilter='undiagnosed'` を独立。未診断は通信状態フィルターには一致させない（推測しない） |
| 0件時の文言とリセット | 「条件に一致するデバイスがありません。」＋フィルターリセットボタン |
| 適用状況の可視化 | `activeFilters` によるチップ（条件ごとに×で個別解除）＋「適用中 N 件」 |
| PC横並び／スマホ縦並び | `grid gap-3 sm:grid-cols-2 lg:grid-cols-5`（1列→2列→5列） |
| フィルター変更でAPIを呼ばない | 絞り込みは `loadDevices()` と保存済み診断結果のみ。fetchは診断・観測データ取得ボタンのみ |
| 月次データ取得は選択機器を対象 | `MonthlyView` に `initialSerials` を追加し、一致した機器だけを初期選択（一致0件時は全有効機器＋注記） |
| 通信状態が異常でもCSV取得を禁止しない | 取得可否・通信状態はCSVボタンの活性条件に含めない（親機・無効のみ対象外）。出力前に選択機器一覧を確認 |

## M-2 フィルターの選択肢

| 条件 | 選択肢 |
|---|---|
| シリーズ | すべて / TR7 / RTR500B / RTR-500（登録0件のシリーズは選択不可） |
| 通信状態 | すべて / 正常 / 更新遅延 / 通信エラー / 停止疑い / 不明 |
| データ取得可否 | すべて / 取得可能 / 過去データのみ / 取得失敗 / データなし / 未診断 / 未確認 / 未対応 |
| 選択状態 | すべて / 選択済み / 未選択 |
| 検索 | 機器名称・型番・シリアル番号（設置場所・補足・親機名も対象） |

- 「停止疑い」「未確認」は指示の選択肢には無いが、既存の判定区分（v1.1.3）を落とすと該当機器が一覧から辿れなくなるため残した。
- 各選択肢には該当台数を併記（データ取得可否・通信状態・選択状態は、通常表示・シリーズ・検索を適用した母数で集計）。

## M-3 通常表示設定の保存と後方互換

- 保存キーは従来どおり `ondotori.monthlyDevices.v3`。`visibleByDefault` を1項目追加するだけで、既存項目は変更しない。
- 既存データに `visibleByDefault` が無い場合は `true`（通常表示）として読み込む（`raw.visibleByDefault !== false`）。JSON入出力も同じ正規化を通る。
- 通常非表示にしても機器レコード・診断履歴（`ondotori.diagnosis.v1`）は削除しない。`全機器を一斉診断` の対象にも含める。
- 端末間の同期は従来どおり JSON 保存／読み込み（Supabase必須ではない）。

## M-4 絞り込み条件の保存

- `ondotori.homeFilters.v1` に シリーズ・データ取得可否・通信状態・選択状態・検索語・「非表示機器も表示」を保存。
- 選択（チェック）状態はこのキーには保存しない（画面を閉じると解除）。画面移動（タブ切替）では維持。
- APIキー・ログインID・パスワード・セッションCookie・観測データは保存しない。

## M-5 検証結果（サンドボックス）

| 検証 | 結果 |
|---|---|
| `npm run typecheck`（画面・API） | 0エラー |
| `npm run build` | 成功 |
| v1.1.4 既存ロジック検証（フィルター・診断回帰） | 45/45 PASS |
| v1.1.4 追加ロジック検証（通常表示・選択状態・件数・鮮度） | 31/31 PASS |

追加検証の内容: `isDefaultVisible` の後方互換（未設定→通常表示）、`hiddenDevices`、通常非表示の初期除外と「非表示機器も表示」での復帰、選択済み／未選択フィルター、シリーズ・通信状態・データ取得可否・検索との複合、母数（scope）を使った台数集計、`activeFilters` のチップ生成、24時間境界の鮮度判定、親機・無効機器の操作対象外、選択IDの整合。

## M-6 未検証（実環境が必要）

- Vercel Preview での表示・操作（PC幅／スマートフォン幅の縦横切替を含む）
- 実APIでの診断（20台一斉・表示中・選択・個別）とレート制限待機の実時間
- ブラウザ実機での localStorage 復元（通常表示設定・絞り込み条件）、既存 v3 データの読み込み
- 月次データ取得の選択引き継ぎ（Supabase の機器一覧との一致が必要）
- Excel での CSV 表示、モバイル実機のタップ操作

上記は「動作確認済み」ではない。Preview での確認手順は DELIVERY.md の該当節を参照。

## 付録N v1.1.5 モバイルUI・レスポンシブ対応

### N-1 方針
- 変更はUI層のみ。API接続・データ取得（`src/lib/` の取得処理、`src/server/`、`api/index.ts`）は変更していない。
- ブレークポイントは CSS（Tailwind の `md` / `lg`）で切り替える。
  - 1024px以上: 既存の一覧表レイアウト（PC版）をそのまま表示
  - 768〜1023px: 既存の一覧表（タブレット）
  - 767px以下: カード型のモバイルUI
- PC版とモバイル版は同じ React state（`App.tsx` の `homeSelection`・`HomeView` の `filters`）を共有するため、
  画面幅を変えても選択・絞り込み条件は解除されない。

### N-2 追加したファイル
| ファイル | 役割 |
|---|---|
| `src/components/mobile/MobileHeader.tsx` | モバイル版ヘッダー（OAAアイコン・アプリ名・v1.1.5・ハンバーガーメニュー）。メニューは ホーム／機器管理／取得履歴 の3つだけ |
| `src/components/mobile/MobileFilterSheet.tsx` | Bottom Sheet 形式のフィルターパネル。Esc・背景タップ・閉じるボタンで閉じる。フォーカスをパネル内に保持し、背景スクロールを停止する |
| `src/components/mobile/MobileDeviceCard.tsx` | デバイスカード（選択・名称・型番/シリアル・通信状態・取得可否・前回診断日時・個別診断） |
| `src/components/mobile/MobileSelectionBar.tsx` | 画面下部の選択操作バー（○台選択中／月次CSVを取得）。セーフエリア対応、0台で非表示 |

### N-3 変更したファイル
| ファイル | 変更内容 |
|---|---|
| `src/App.tsx` | モバイルヘッダーの表示（`md` 未満）、PCヘッダーを `md` 以上に限定、main の余白調整、バージョン表記を v1.1.5 に更新 |
| `src/views/HomeView.tsx` | モバイル版ホーム（タイトル→検索→絞り込み/一斉診断→選択状態→カード一覧→下部操作バー）を追加。既存のPC版セクションは `md` 以上でのみ表示。観測データ表示（04〜08）はPC・モバイル共通で残置。一斉診断の完了表示に「未対応」を追加 |
| `src/views/DevicesView.tsx` | モバイル版のカード一覧と、画面下部モーダルでの編集。既存の一覧表は `lg` 以上で維持。通常表示／通常非表示・有効／無効の切り替えをカードからも実行可能 |
| `src/views/HistoryView.tsx` | モバイル版のカード表示（実行日時・対象年月・対象デバイス・取得件数・保存件数・結果・エラー内容）。空状態は「取得履歴はありません。」。一覧表は `md` 以上で維持。React の key 警告（Fragment）も修正 |
| `src/index.css` | `body { overflow-x: hidden }`（ページ全体の横スクロール防止） |
| `tailwind.config.js` | 「過去データのみ」用の青 `info: #1f5f9e` を追加 |
| `index.html` | viewport に `viewport-fit=cover`（セーフエリア）、タイトル更新 |
| `package.json` | version 1.1.5 |
| `src/components/Tabs.tsx` | コメントのバージョン表記のみ |
| `scripts/apply-develop-v1.1.5.sh` | develop 適用スクリプト（新規） |

### N-4 モバイル版の画面構成（ホーム）
1. ヘッダー（OAA・アプリ名・v1.1.5・ハンバーガー）
2. デバイス一覧タイトル（登録／通常非表示／診断済みの台数）
3. 検索欄（機器名・型番・シリアル番号・グループ名。ブラウザ内で絞り込み、APIは呼ばない）
4. 「絞り込み」（白背景・グレー枠・フィルターアイコン）と「一斉診断」（オレンジ）の2ボタン
5. 診断の進捗（診断中 ○／○台・成功／失敗／未対応・中止ボタン）
6. 「表示 ○台／選択 ○台」と「選択済みのみ」トグル、適用中チップ
7. デバイスカード一覧（0件時は「条件に一致するデバイスがありません。」＋リセット）
8. 画面下部の操作バー（1台以上選択時のみ）

### N-5 状態表示
- 通信状態: 正常=緑 / 更新遅延=黄 / 通信エラー・停止疑い=赤 / 不明=グレー（色＋文字）
- データ取得可否: 取得可能=緑 / 過去データのみ=青 / 取得失敗=赤 / 未診断・未対応=グレー（色＋文字）
- カード下部に「前回診断：YYYY/MM/DD HH:mm」を表示し、履歴が無ければ「未診断」。
  24時間を超える結果には「24時間以上前の結果」を併記し、現在の通信状態と混同しない旨を一覧下に明記。

### N-6 既存機能の扱い
- 一斉診断は登録済みの有効な全機器（フィルター非表示・通常非表示も含む）を対象。起動時の自動診断は行わない。
- 個別診断は対象カードのみ更新し、他の機器の診断結果・選択状態は変更しない。
- 月次CSVは既存の `MonthlyCsvView` をそのまま使用（選択機器のみ引き継ぎ、7日分割・重複除去・欠測確認・CSV・ZIP）。
  通信状態が異常でもCSV取得は禁止しない。
- ログイン認証・セッション・レート制限・保存キー（`ondotori.*`）・Supabase非必須・Cron無効は変更なし。

### N-7 検証結果（サンドボックス）
- `npm run typecheck`: 0エラー
- `npm run build`: 成功
- 画面描画の目視確認: Vite のプレビュー（モックデータ8台、実APIなし）を 320px / 390px / 1024px で撮影し、
  画像解析で「横方向のはみ出し・カードの崩れ」が無いことを確認。390px でヘッダーのバージョン表記が
  右端で欠ける指摘があったため `truncate` を追加（再撮影は未実施）。
- フィルターパネル: 390px で下部表示・暗幕・見出し・閉じる・リセット／適用を確認。
  条件5項目はパネル内スクロールで表示（1画面に全項目は入らない）。
- 撮影はモックデータのため、実データでの台数・状態表示は未確認。

### N-8 未検証
- Vercel Preview へのデプロイと実機表示（320/375/390/430/768/1024/1440px）
- 実APIでの一斉診断・個別診断・レート制限待機、実機での localStorage 復元
- 実機のタップ操作・スクリーンリーダー・キーボード操作（実装のみ）
- 月次CSV/ZIP の実データ取得（既存処理のため変更なし）

---

# 付録O — v1.2.0 Box OAuth 2.0 連携・接続テストCSV保存

作成日: 2026年12月17日 / バージョン: 1.2.0（v1.1.5 からの追加。既存機能・保存キー・環境変数は変更なし）

## O-1 追加したもの（実装済み）

| 区分 | 内容 |
| --- | --- |
| OAuth | Authorization Code + PKCE(S256) + state（サーバー保存・10分・一度きり） + state 束縛 Cookie。`/api/box/connect` → Box 認可 → `/api/box/callback` |
| 接続管理 | 状態（接続済み／未接続／認証期限切れ／接続エラー／権限不足）、接続アカウント、最終認証・最終接続確認・最終バックアップ日時と結果、接続確認、接続解除（Box 側 revoke を試行） |
| フォルダ | 一覧（フォルダのみ・1000件ページング）、階層移動（上へ／開く）、`permissions.can_upload` の確認、保存先フォルダIDの保存。書き込み不可フォルダは選択拒否（403） |
| テストCSV | 8手順（認証確認→フォルダ権限→生成→アップロード→結果確認→ファイルID→再取得して SHA-1 と本文を検証→画面表示）。架空の測定値のみ。同名既存時は時刻付き別名で新規作成（上書きしない）。削除は画面の確認＋API の `confirm: true` 必須 |
| トークン保存 | AES-256-GCM で1レコードに暗号化し Upstash Redis（Free）へ保存。更新は `SET NX PX` ロック＋Lua 解放で排他。401 時は条件付きで1回だけ再更新。失敗時は既存トークンを破壊せず状態だけ「認証期限切れ」に |
| 画面 | `src/views/BoxView.tsx`（PC/モバイル共通・44px タップ領域）。ホーム画面と PC ヘッダー配下に「Box連携」への導線（ヘッダーの3メニューは v1.1.5 のまま） |

## O-2 追加ファイル

- `src/server/lib/box/config.ts` / `crypto.ts` / `store.ts` / `oauth.ts` / `connection.ts` / `client.ts` / `testCsv.ts`
- `src/server/routes/box.ts`、`src/views/BoxView.tsx`
- `docs/BOX_INTEGRATION.md`（調査・保存先の比較・日次バックアップ／月次CSV／Excel更新／古いバックアップ整理の設計）
- `scripts/apply-develop-v1.2.0.sh`

変更ファイル: `src/server/router.ts`、`src/lib/api.ts`、`src/types.ts`、`src/lib/format.ts`、`src/App.tsx`、`src/components/Tabs.tsx`、`src/components/mobile/MobileHeader.tsx`（APP_VERSION）、`src/views/HomeView.tsx`（Box連携への入口・版表示）、`index.html`、`package.json`、`.env.example`、`.gitignore`（`.box-store/`）

## O-3 環境変数（追加）

`BOX_CLIENT_ID` / `BOX_CLIENT_SECRET` / `BOX_REDIRECT_URI`（`https://<本番ホスト>/api/box/callback`） / `BOX_TOKEN_ENCRYPTION_KEY`（32バイト鍵: `openssl rand -base64 32`） / `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`（Vercel Marketplace の Upstash Redis Free。`KV_REST_API_URL` / `KV_REST_API_TOKEN` でも可）

既存の環境変数（`APP_LOGIN_PASSWORD` `SESSION_SECRET` `ONDOTORI_*` `SUPABASE_*` `CRON_SECRET`）は変更・削除なし。テスト用の上書き（`BOX_AUTHORIZE_URL` `BOX_API_BASE_URL` `BOX_UPLOAD_BASE_URL` `BOX_TOKEN_STORE_DIR` `BOX_ALLOW_INSECURE_REDIRECT`）は通常未設定。

## O-4 検証結果（この環境で実施）

- `npm run typecheck` 0エラー、`npm run build` 成功（CSS 33.44 kB / JS 403.33 kB・gzip 111.69 kB）
- モックの Box API とモックの Upstash REST を使った自動テスト **22 件すべて PASS**（暗号化の改ざん検知、未ログイン 401、state 不一致・再利用拒否、PKCE 検証、暗号文にトークン平文が含まれないこと、接続確認、フォルダ一覧・権限・選択、テスト保存 8 手順・SHA-1 検証、同名時の別名保存、削除の確認必須、並行更新で refresh 1 回、401 再試行、refresh 失敗時にトークンを消さない・再接続で復旧、403 で権限不足、切断、破損データ、保存先未設定で 503）
- 画面表示（モック API、Vite）: 390px / 1280px / 認証期限切れ 390px のスクリーンショットを取得し画像解析で確認（結果は最終報告に記載）
- Serverless Functions 1 個（`api/index.ts` のみ）、`vercel.json` に crons なし

## O-5 未検証（確認済みと扱わない）

- 実在の Box アカウント・Box Developers アプリでの OAuth 認証（Client ID / Secret がこの環境に無い）
- Vercel 上での Upstash Redis 接続、実環境での Preview 表示・実機操作
- 実データを使った日次バックアップ等（設計のみ・未有効のため）

## O-6 設計のみ（未有効）

日次自動バックアップ／月次CSVの自動生成／既存Excelの月次更新／古いバックアップの整理。Cron は追加せず、自動実行は行わない。詳細は `docs/BOX_INTEGRATION.md`。

---

# 付録P — v1.2.0 デプロイ修正（Serverless Functions 12個上限エラー対応・バージョンは 1.2.0 のまま）

## P-1 発生したエラー

Vercel Hobby プランへのデプロイ時に `No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan.` で失敗。

## P-2 原因（調査結果）

- Vercel は `api/` 配下の `.ts` / `.js` などのファイルを 1 ファイル = 1 Serverless Function として数える（`api/archive/run.ts` のようなネストも 1 個ずつ）。
- v1.2.0 の配布 zip 自体は `api/index.ts` の **1 個だけ**（`/api/*` はすべて `api/index.ts` → `src/server/router.ts` が内部で振り分ける）。Box 関連ルートも `src/server/routes/box.ts` にあり、追加の Function は 0 個。
- しかし develop ブランチには v1.0.x 時代の per-route な API ファイルが残っていた。最大 15 個（`api/login.ts` `api/logout.ts` `api/session.ts` `api/devices.ts` `api/observations.ts` `api/test-connection.ts` `api/archive.ts` `api/archive/summary.ts` `api/archive/jobs.ts` `api/archive/rows.ts` `api/archive/run.ts` `api/archive/retry.ts` `api/cron/monthly.ts` `api/cron/resume.ts` `api/[...path].ts`）＋ `api/index.ts` = 最大 16 個となり、Hobby の上限 12 個を超過する。
- これまでの適用スクリプト（`apply-develop-v1.1.x.sh` / `v1.2.0.sh`）は「上書き・追加のみ」で旧ファイルを削除していなかった。成果物リポジトリにも旧ファイル（`api/[...path].ts` `api/archive.ts` `api/archive/run.ts` `api/cron/resume.ts` `api/session.ts`）が残存していた。

## P-3 修正内容（バージョン 1.2.0 のまま・API コードの変更なし）

- `scripts/fix-vercel-functions-v1.2.0.sh` を新規追加: develop の `api/` から `api/index.ts` 以外のファイルを tracked / untracked を問わず削除し、`.vercelignore` を作成・検証（Functions = 1）してから commit / push する。src・環境変数・`vercel.json`・既存データ・他ブランチには触れない。2 回目実行時は無変更で終了。
- `.vercelignore` を新規追加: `api/*` を無視し `!api/index.ts` で許可（旧ファイルが残っていてもデプロイ対象に含めない二重の安全策）。
- `scripts/apply-develop-v1.2.0.sh` を更新: zip 展開直後に旧 API エントリポイントを自動削除し、`.vercelignore` を用意し、Functions が 1 個でなければ警告（12 個超なら中止）する。
- API ルートの統合は v1.2.0 のまま: `/api/box/*`（status / connect / callback / disconnect / check / folders / folder / test-upload / test-file/delete）は `api/index.ts` → `src/server/router.ts` → `src/server/routes/box.ts` で処理。OAuth（PKCE S256・state・state 束縛 Cookie）、トークンの AES-256-GCM 暗号化、ログイン必須・同一オリジン検査は変更なし。
- `api/index.ts`・`vercel.json`（crons なし・rewrite のみ）・`package.json`（version 1.2.0）は変更なし。

## P-4 適用方法

```bash
cd ~/ondotori-auto-archive && git checkout develop && git pull --ff-only
bash scripts/fix-vercel-functions-v1.2.0.sh ~/ondotori-auto-archive
```

（新 zip を従来の `bash scripts/apply-develop-v1.2.0.sh ~/ondotori-auto-archive ~/Downloads/ondotori-auto-archive-v1.2.0.zip` で適用しても、スクリプトが旧 API を自動削除する）

## P-5 検証結果（この環境で実施）

- `npm run typecheck` 0 エラー、`npm run build` 成功（CSS 33.44 kB / JS 403.34 kB・gzip 111.69 kB）
- モック Box API + モック Upstash REST の自動テスト **22 件すべて PASS**（再実行。既存機能・Box OAuth の欠落なし）
- 旧 API 16 ファイル＋ `api/index.ts`（計 17 ファイル、v1.0.x 相当）を持つ develop ブランチをローカルの bare リポジトリで再現し、`fix-vercel-functions-v1.2.0.sh` を実行 → 16 ファイル削除・`.vercelignore` 追加・push、remote の `api/` は `api/index.ts` のみ（Functions 1 個）。`src/router.ts` は未変更。2 回目実行は「変更はありません」で終了
- 配布 zip 内の Serverless Functions: `api/index.ts` の 1 個のみ（`api/` 配下の `.ts/.js` は 1 ファイル）。`vercel.json` に `crons` なし

## P-6 未検証

- 実際の Vercel Hobby プロジェクトでの再デプロイ成功（この環境からは Vercel へデプロイできないため、Function 数のカウントとスクリプト動作のみ確認）

---

# 付録Q — v1.2.0 表示修正（Supabase 未設定の説明欄を削除・バージョンは 1.2.0 のまま）

## Q-1 修正内容

- `src/App.tsx` から、全画面の上部に表示していた説明欄「Supabase 未設定（v1.2.0 では必須ではありません）」（`Notice tone="info"` と `meta={setup.supabaseMissing}`）を削除した。
- 同じ目的の Supabase 未設定表示は他に無いことを確認（`src/views`・`src/components` を検索。`DevicesView` の「保存場所と保存範囲（データベース不使用）」は localStorage の説明であり Supabase 未設定の表示ではないため維持）。
- 削除は表示ブロックのみ。`setup`（`session.setup.supabase`）は `DevicesView` の `supabaseReady` 判定で引き続き使用しており、`src/server/routes/session.ts` の `setup.supabaseMissing` 返却、Supabase 関連コード（`src/server/lib/supabase.ts`、`src/components/SupabaseDevices.tsx`、`src/server/routes/devices.ts`・`archive.ts`・`cron.ts`）、環境変数（`SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`）、`supabase/schema.sql`、保存済みデータは一切変更・削除していない。

## Q-2 変更ファイル

- `src/App.tsx`（Supabase 未設定の説明欄 10 行を削除）のみ。差分は削除のみで追加行なし。
- `docs/DELIVERY.md`（本付録を追記）

## Q-3 変更していないもの

- `api/index.ts`（Serverless Functions は 1 個のまま）、`vercel.json`（crons なし）、`package.json`（version 1.2.0）、Box 連携（`src/server/lib/box/*`・`src/server/routes/box.ts`・`src/views/BoxView.tsx`）、T&D WebStorage 接続、機器管理（localStorage）、取得履歴、月次CSV出力、認証処理（`src/server/lib/auth.ts`・`src/server/routes/session.ts`）、既存環境変数。

## Q-4 検証結果（この環境で実施）

- `npm run typecheck` 0 エラー、`npm run build` 成功（CSS 33.44 kB / JS 402.74 kB・gzip 111.50 kB）
- ビルド済み `dist/assets/*.js` に「Supabase 未設定」「必須ではありません」の文字列が含まれないこと（grep 0 件）
- モック Box API + モック Upstash REST の自動テスト **22 件すべて PASS**（サーバー側は無変更）
- 配布 zip の Serverless Functions は `api/index.ts` の 1 個のみ

## Q-5 未検証

- Vercel 上での再デプロイ後の画面表示（この環境からは Vercel へデプロイできないため、ビルド成果物の文字列確認まで）
