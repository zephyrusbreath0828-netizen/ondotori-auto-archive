# Ondotori Auto Archive v0.1

T&D（ティアンドデイ）「おんどとり WebStorage」に保存された **TR-71wb** の観測データを、
公式公開API経由で取得する **API接続テスト用** Webアプリです。

- 画面: React + TypeScript + Vite + Tailwind CSS
- サーバー: Vercel Serverless Functions（`/api`）
- APIキーは **Vercelの環境変数のみ** に保存し、ブラウザへは一切送信しません
- アプリ自体にもパスワード認証（HMAC署名付き HttpOnly Cookie）を実装

> v0.1 の目的は「APIに繋がるか」「実データが取れるか」の検証です。
> 定期取得・Supabase保存・グラフ・統計解析は実装していません（将来バージョン）。

---

## 1. 公式API仕様（実装の根拠）

実装前に以下の公式ドキュメントを確認し、URL・メソッド・ヘッダー・パラメータ・レスポンスを
推測せずに実装しています。

| 項目 | 内容 |
| --- | --- |
| ドキュメント | https://ondotori.webstorage.jp/docs/api/ |
| ベースURL | `https://api.webstorage.jp/v1` |
| 認証 | リクエストボディの `api-key`（45文字）/ `login-id`（8文字）/ `login-pass`（4〜16文字） |
| メソッド | `POST` + ヘッダー `X-HTTP-Method-Override: GET`、`Content-Type: application/json` |
| 使用エンドポイント | `/v1/devices/current`（現在値）/ `/v1/devices/latest-data`（直近300件）/ `/v1/devices/data`（指定期間） |

参照ページ:

- はじめにお読みください — https://ondotori.webstorage.jp/docs/api/
- 現在値の取得 — https://ondotori.webstorage.jp/docs/api/reference/devices_device.html
- 直近データの取得（最新300件） — https://ondotori.webstorage.jp/docs/api/reference/devices_latest-data.html
- 指定期間・件数によるデータの取得 — https://ondotori.webstorage.jp/docs/api/reference/devices_data.html
- エラーコード一覧 — https://ondotori.webstorage.jp/docs/api/errorcodes.html
- API KEYの取得 — https://ondotori.webstorage.jp/docs/api/authentication/auth_apikey.html

### レートリミット（公式記載）

| API | 制限 |
| --- | --- |
| `/devices/current` | 10回 / 120秒 |
| `/devices/latest-data` | 60回 / 60秒 |
| `/devices/data` | 20回 / 60秒、または 160,000件 / 3600秒 / 機器毎 |

### レスポンスの扱い

- `data[]` は **新しい順** で返るため、サーバー側で `unixtime` の昇順に並べ替えて返します。
- `unixtime` はUTCのUNIX秒。表示は `time_diff`（機器の時差・分）と `dst_flg` を加算した
  機器ローカル時刻で行います。
- `ch1` / `ch2` は文字列。`E0`〜`E3` は測定エラー値であり、**数値として補完しません**。
- チャンネル名・単位はレスポンスの `channel[]` を優先します。

---

## 2. ファイル構成

```
.
├── api/                       # Vercel Serverless Functions（サーバー専用）
│   ├── _lib/
│   │   ├── auth.ts            # パスワード認証・セッションCookie・試行回数制限
│   │   ├── http.ts            # 共通レスポンス（no-store / エラー形式）
│   │   ├── validate.ts        # 入力値検証
│   │   └── webstorage.ts      # T&D APIクライアント・エラー翻訳
│   ├── login.ts               # POST /api/login
│   ├── logout.ts              # POST /api/logout
│   ├── session.ts             # GET  /api/session（設定済みかどうかだけ返す）
│   ├── test-connection.ts     # POST /api/test-connection（4項目の接続テスト）
│   └── observations.ts        # POST /api/observations（期間指定の観測データ）
├── src/
│   ├── components/            # 画面部品（Brand / LoginGate / DeviceForm ほか）
│   ├── lib/                   # api クライアント / CSV生成 / 日時ユーティリティ
│   ├── App.tsx
│   ├── main.tsx
│   ├── index.css
│   └── types.ts
├── index.html
├── tailwind.config.js
├── postcss.config.js
├── vite.config.ts
├── tsconfig.json
├── tsconfig.api.json
├── vercel.json
├── .env.example
└── .gitignore
```

---

## 3. 環境変数

Vercel の **Project Settings → Environment Variables** に登録します。
`Vercel` の値はブラウザへ配信されません（`VITE_` 接頭辞を付けないでください）。

| 変数名 | 必須 | 内容 |
| --- | --- | --- |
| `ONDOTORI_API_KEY` | 必須 | WebStorage の API KEY（45文字） |
| `ONDOTORI_LOGIN_ID` | 必須 | WebStorage の利用者ID（8文字、参照専用IDも可） |
| `ONDOTORI_LOGIN_PASS` | 必須 | 上記IDのパスワード |
| `APP_LOGIN_PASSWORD` | 必須 | アプリのログインパスワード（社内共有） |
| `SESSION_SECRET` | 必須 | セッションCookie署名鍵（32バイト以上のランダム文字列） |

`SESSION_SECRET` の生成例:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 4. ローカル開発

```bash
npm install
cp .env.example .env      # 値を記入（.env は .gitignore 済み）
npm run dev               # 画面のみ（http://localhost:5173）
vercel dev                # 画面 + API を同時に起動（http://localhost:3000）
```

`npm run dev` 単体では `/api` が動作しません。API込みで確認する場合は `vercel dev` を使います。

```bash
npm run typecheck         # 画面・API両方の型チェック
npm run build             # 型チェック + 本番ビルド（dist/）
```

---

## 5. Vercel へのデプロイ

1. GitHub にリポジトリを作成し、このフォルダの中身を push（`.env` は含めない）
2. Vercel → **Add New… → Project** → 該当リポジトリを **Import**
3. Framework Preset が **Vite** になっていることを確認（Build Command: `npm run build` / Output Directory: `dist`）
4. **Environment Variables** に上記5つを登録（Production / Preview / Development すべてにチェック）
5. **Deploy** を押す
6. 発行された URL を開き、`APP_LOGIN_PASSWORD` でログイン

---

## 6. セキュリティ

- APIキーはサーバー側の環境変数のみ。ブラウザ・localStorage・ログ・画面へ出しません。
- すべてのデータAPIは `requireSession()` を通し、未認証は `401` を返します。
- セッションは HMAC-SHA256 署名付き Cookie（`HttpOnly` / `SameSite=Strict` / 8時間）。
- ログインは 8回 / 10分でレート制限（IP単位）。
- POST は `Origin` と `Host` の一致を確認（CSRF対策）。
- `api-key` 等を含むリクエストボディはエラーメッセージ・ログに出力しません。
- `vercel.json` で `X-Frame-Options: DENY` などのヘッダーを付与。

### 制約（無料枠で実装した場合の注意）

- ログイン試行回数の制限は **サーバーレスインスタンスごとのメモリ保持** です。
  分散環境では厳密ではないため、公開範囲を限定する場合は Vercel の
  Deployment Protection（Proプラン）や、Vercel WAF / Upstash Redis による
  レート制限の併用を推奨します。
- パスワードは1つだけの共有方式です。利用者ごとの個別アカウント・監査ログは未実装です。

---

## 7. 未確認事項（実機接続テスト前）

以下は公式ドキュメントに記載がない、または当環境では検証できていません。

- 指定シリアル番号が存在しない場合の正確なエラーコード
  （公式のエラー一覧に「機器未登録」専用コードはなく、`400` または `401` で返る可能性があります）
- 「機器へのアクセス権限なし」専用のエラーコード（同上。`403` は公式には「HTTPS必須」の意味です）
- TR-71wb の `time_diff` 既定値（通常 540 分 = JST を想定）
- 実データの取得・CH1/CH2 の値・レート制限の実測

実機での接続テスト結果は別途「接続テスト手順」に従って確認してください。

---

## バージョン履歴

| バージョン | 内容 |
| --- | --- |
| v0.1.x | T&D WebStorage 接続テスト・観測データ取得の初期版 |
| v1.0.0 | 月次アーカイブ（Supabase 保存）・ログイン認証・機器管理 |
| v1.1.0 | 月次CSV出力（7日以内の区間を分割取得） |
| v1.1.1 | WebStorage 登録機器一覧・稼働状態、8チャンネル対応 |
| v1.1.2〜v1.1.5 | 取得処理・画面の修正（安定性・モバイル表示） |
| v1.2.0 | Box OAuth 2.0 連携（PKCE・AES-256-GCM・Upstash Redis・フォルダ選択・テストCSV検証）／単一関数構成（api/index.ts） |
| v1.5.0 | ホーム画面を「月次バックアップ」に再設計（3ステップ・実行結果・自動回収の状態・過去の実行履歴）／ヘッダーを ホーム・機器管理・保存データ・設定 に整理／保存データ画面（バックアップCSV・Excel解析）／設定画面（Box設定・自動回収設定・詳細設定） |
| v1.6.0 | 保存方式を変更: Boxには機器別・月別の月次CSV（`グループ名_機器名_yyyymm.csv`）だけを保存し、日次自動回収・月次バックアップのたびに月次CSVへ統合（新バージョン保存→再取得検証→失敗時は旧版へ復帰）。日次CSVは新規作成しない。保存データ画面は月次CSV優先＋旧日次CSVとの照合、設定画面に保存方式の説明を追加 |
| v1.4.0 | 原本CSVの長期保全（`グループ名_機器名_yyyymmdd.csv`）・月次CSV生成・解析用Excel（先頭「解析用」シートの日別最高/最低/平均＋年月別シート）・Boxへの保存/更新/検証・BOX画面「解析用Excel」 |
| v1.3.0 | UI再構成（ホームを観測データ中心に／ヘッダーメニューに BOX を追加／Box接続・バックアップ管理を BOX 画面へ集約）＋ Supabase を使わない日次自動バックアップ（Box へ直接保存・重複排除・訂正履歴・取得漏れ補完・保存後検証・Vercel Cron・バックアップ履歴） |


## v1.4.0 で追加した API（すべて `api/index.ts` の内部ルーター経由・Serverless Functions は増えない）

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/analysis/status` | 解析用Excelの状態（対象機器・月次CSV・保存済みExcel・生成履歴） |
| POST | `/api/analysis/monthly` | 日次CSV（Box）から月次CSV（`グループ名_機器名_yyyymm.csv`）を生成して再取得検証 |
| POST | `/api/analysis/excel` | 月次CSVを読み込み解析用Excelを生成（内容のみ返す。Boxへは保存しない） |
| GET | `/api/analysis/excel/download` | 生成した解析用Excelをダウンロード |
| POST | `/api/analysis/excel/save` | 解析用Excelを Box の「解析用Excel」フォルダへ保存／更新（検証つき） |
| POST | `/api/analysis/excel/folder` | 解析用Excelの保存先フォルダを変更 |
| POST | `/api/analysis/update-policy` | 既存Excelの更新の有効／無効（検証済みExcelがあるときだけ有効化できる） |

解析用Excel: 先頭シート「解析用」（対象年の全日付 × 測定項目ごとの 最高・最低・平均）、続いて年月別シート `yyyymm`（A列 観測日時、B列以降 測定項目ごとの列）。欠測は空欄（0にしない）、エラー値（E0〜E3など）は文字列のまま残し集計から除外。1シート 1,048,575 行を超える月は別ファイルに分割する。


## v1.5.0 で追加した API（すべて `api/index.ts` の内部ルーター経由・Serverless Functions は増えない）

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/monthly-backup/status` | ホームの月次バックアップ状態（最新の実行結果・実行履歴・Box接続・自動回収は `/api/backup/status`） |
| POST | `/api/monthly-backup/run` | 月次バックアップ実行。`{year, month, serials}` で開始、`{jobId}` で続き、`{retryOf, serials?}` で要確認・失敗の機器だけ再実行。1回の呼び出しは時間予算（既定45秒・`MONTHLY_BACKUP_BUDGET_MS`）で区切り、進捗を Upstash に保存する |
| GET | `/api/data/files` | 保存データ一覧（日次原本CSV・月次CSV。状態に記録があるものだけ） |
| GET | `/api/data/file` | 保存済みCSVのダウンロード（`kind=daily\|monthly&fileId=…`。読み取りのみ） |
| GET | `/api/data/preview` | 保存済みCSVの内容確認（先頭20行） |

処理は既存の `processDay`（取得・照合・重複検出・不足補完・原本CSVの保存・再取得照合）と `buildMonthly`（月次CSVの生成・保存・再取得照合）をそのまま呼び出しており、同じ処理を二重実装していない。


## v1.6.0 で変わったこと（月次CSVへの継続統合方式）

- Boxへ保存するのは **1機器・1か月につき1つの月次CSV**（`グループ名_機器名_yyyymm.csv`）だけになりました。日次CSV（`_yyyymmdd.csv`）は新しく作りません。
- 日次自動回収（Cron `/api/cron/backup`・手動 `/api/backup/run`）とホームの月次バックアップ（`/api/monthly-backup/run`）は、1日分を取得するたびに `src/server/routes/monthlyCsv.ts` の `accumulateDay` で月次CSVへ統合します。
  1. 対象月の月次CSVを Box から取得（無ければ新規作成） 2. 新しい観測データと `(観測日時, チャンネル名)` で突き合わせ 3. 重複除去・値の訂正（訂正は `_history.csv` に追記）4. 観測日時順に並べ替え 5. 更新前の SHA-1 を `If-Match` に付けて新バージョンとして保存（412 なら上書きせず要確認）6. 再取得して件数・観測期間・チェックサム・バイト数を検証 7. 検証失敗時は更新前の内容を新バージョンとして再保存し旧版へ復帰。
- 同時実行防止: 機器×月のロック（`ondotori:backup:lock:mcv:<serial>:<yyyymm>`）＋ Box の `If-Match`（楽観的ロック）＋既存の実行ロック（`ondotori:backup:lock:run` / `ondotori:backup:lock:monthly`）。
- 状態: `ondotori:backup:monthlycsv:v1`（AES-256-GCM・AAD `ondotori-backup-monthlycsv-v1`）。保存データ画面・解析用Excelが読む `ondotori:analysis:state:v1` の月次CSV記録も同時に更新します。
- 月次バックアップの再実行は、月次CSVに観測データが無い日（＋今月は今日）だけを取り込みます（`planMissingDates`）。既存データは重複しません。
- 解析用Excel（`/api/analysis/excel`）は月次CSVから生成します（変更なし）。`POST /api/analysis/monthly` は月次CSVが既にあれば**再取得して保存記録と照合**（作り直さない）、無ければ旧方式の日次CSVから作る移行経路になります。
- 旧日次CSVは自動削除しません。`GET /api/data/files` は `legacyDaily`（件数の概要）を返し、`POST /api/data/legacy-check` で旧日次CSVと月次CSVの内容を照合できます（読み取りのみ）。
- 追加の環境変数はありません。

## v1.6.1（バックアップ先フォルダ変更の修正）

- 保存先フォルダを選び直したあと、月次バックアップ（日次自動回収・ホームの月次バックアップ）が新しいフォルダではなく
  旧フォルダの月次CSVを見に行き、新しいフォルダへ保存されない不具合を修正しました。
  月次CSVの保存状態に保存先フォルダIDを持たせ、保存先が変わったときは旧フォルダの月次CSVを変更せずに
  同じ内容を新しい保存先へ複製して引き継ぎます（1機器1か月1CSVを維持）。
- 「このフォルダを保存先に設定」は、現在選択しているフォルダIDだけを送信し、サーバーは保存後に
  Upstash Redis から設定を読み直してフォルダIDが一致したときだけ成功を返します。画面はさらに設定を再取得して一致を確認してから成功を表示します。
- フォルダ選択画面に「現在設定されている保存先／現在選択しているフォルダ／選択フォルダのID／書き込み権限」を表示し、保存ボタンに選択中のフォルダ名を表示します。

## v1.7.0（RTR500B／RTR-500シリーズ対応・親機子機管理）

- 機器管理画面を「① 機器一覧」「② 親機管理」「③ 一括登録」の3タブに分けました。
  - 親機管理: 親機（RTR500BW／RTR500BM／RTR500BC／RTR-500シリーズの親機）を登録・編集します。保存先は Upstash Redis（キー `ondotori:rtr500:units:v1`、AES-256-GCMで暗号化）。
  - 子機の編集画面に「親機設定」（所属する親機・親機シリアル番号・通信方式・API対応状況）を追加しました。親機を変更しても観測データやBoxのファイルは変更せず、付け替え履歴を保持します。
  - 一括登録: CSV（親機型式／親機シリアル番号／子機型式／子機シリアル番号／グループ名／機器名／通信方式）をプレビューしてから登録します。同じシリアル番号は「統合候補」として表示し、新規登録・上書きはしません。
- RTR500B専用API（`POST /v1/devices/data-rtr500`、`remote-serial` と `base-serial` を指定）に対応しました。RTR500BW／RTR500BM を親機とし HTTPS 送信している機器（旧RTR-500シリーズの子機を含む）が対象です。TR7シリーズは従来の `/v1/devices/data` のままです。
  - FTP送信・RTR500BC・旧RTR-500シリーズの親機は専用APIで取得できないため、理由を表示して失敗扱いにします（成功とは表示しません）。
- 機器一覧に API対応状況・親機名 列と「取得診断」ボタンを追加しました。取得診断はBoxへ保存せず、親機情報／子機情報／API対応状況／API接続結果／API応答件数／データ解析後の件数／最新観測日時／エラー内容を表示し、0件のときは理由（対象期間にデータなし／API非対応／認証エラー／親機情報不足／データ解析失敗／通信エラー／原因未特定）を分類して表示します。
- 月次バックアップ（ホーム）は、取得診断と同じ判定で RTR500B専用API と TR7 の取得処理を分岐します。月次CSVの形式・既存CSVとの統合・重複除去・検証・`_history.csv` は従来どおりです。
- 追加のAPI: `GET/POST/DELETE /api/rtr500/units`、`POST /api/rtr500/links`、`POST /api/rtr500/import`、`POST /api/rtr500/diagnose`。追加の環境変数・Serverless Functions はありません（`api/index.ts` の1個のまま）。
