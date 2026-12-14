interface DeviceFormProps {
  deviceName: string;
  serial: string;
  from: string;
  to: string;
  location: string;
  ch1Name: string;
  ch2Name: string;
  busy: boolean;
  canDownload: boolean;
  onDeviceNameChange: (value: string) => void;
  onSerialChange: (value: string) => void;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onLocationChange: (value: string) => void;
  onCh1NameChange: (value: string) => void;
  onCh2NameChange: (value: string) => void;
  onTest: () => void;
  onFetch: () => void;
  onCsv: () => void;
}

export function DeviceForm(props: DeviceFormProps) {
  const {
    deviceName,
    serial,
    from,
    to,
    location,
    ch1Name,
    ch2Name,
    busy,
    canDownload,
  } = props;

  return (
    <section className="card">
      <header className="border-b border-line px-5 py-3.5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] font-bold text-accent">01</span>
          <h2 className="text-[13px] font-bold tracking-tight text-ink">機器設定</h2>
        </div>
        <p className="mt-0.5 text-[11px] text-ink-mute">
          TR-71wb のシリアル番号と取得期間を指定します。
        </p>
      </header>

      <form
        className="space-y-3.5 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          props.onTest();
        }}
      >
        <div>
          <label htmlFor="deviceName" className="label">
            機器名称
          </label>
          <input
            id="deviceName"
            className="input font-sans"
            placeholder="例: 第1ハウス 温度計"
            value={deviceName}
            onChange={(event) => props.onDeviceNameChange(event.target.value)}
            maxLength={32}
          />
        </div>

        <div>
          <label htmlFor="serial" className="label">
            シリアル番号 <span className="text-accent">必須</span>
          </label>
          <input
            id="serial"
            className="input tracking-[0.08em]"
            placeholder="52120001"
            value={serial}
            onChange={(event) => props.onSerialChange(event.target.value)}
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={8}
            required
          />
          <p className="mt-1 text-[10.5px] text-ink-mute">
            8文字の英数字。本体ラベルまたは WebStorage の機器一覧で確認できます。
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="from" className="label">
              取得開始日時
            </label>
            <input
              id="from"
              type="datetime-local"
              className="input px-2 text-[12.5px]"
              value={from}
              onChange={(event) => props.onFromChange(event.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="to" className="label">
              取得終了日時
            </label>
            <input
              id="to"
              type="datetime-local"
              className="input px-2 text-[12.5px]"
              value={to}
              onChange={(event) => props.onToChange(event.target.value)}
              required
            />
          </div>
        </div>

        <details className="group rounded border border-line bg-paper/60 px-3 py-2">
          <summary className="cursor-pointer list-none text-[11.5px] font-semibold text-ink-soft marker:hidden">
            <span className="mr-1 inline-block transition group-open:rotate-90">›</span>
            詳細設定（任意）— 設置場所・CH名称
          </summary>
          <div className="mt-3 space-y-3">
            <div>
              <label htmlFor="location" className="label">
                設置場所
              </label>
              <input
                id="location"
                className="input font-sans"
                placeholder="例: 第1ハウス 北側"
                value={location}
                onChange={(event) => props.onLocationChange(event.target.value)}
                maxLength={40}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="ch1Name" className="label">
                  CH1の名称
                </label>
                <input
                  id="ch1Name"
                  className="input font-sans"
                  placeholder="例: 気温"
                  value={ch1Name}
                  onChange={(event) => props.onCh1NameChange(event.target.value)}
                  maxLength={16}
                />
              </div>
              <div>
                <label htmlFor="ch2Name" className="label">
                  CH2の名称
                </label>
                <input
                  id="ch2Name"
                  className="input font-sans"
                  placeholder="例: 地温"
                  value={ch2Name}
                  onChange={(event) => props.onCh2NameChange(event.target.value)}
                  maxLength={16}
                />
              </div>
            </div>
            <p className="text-[10.5px] leading-relaxed text-ink-mute">
              ここで入力した内容は画面表示用です。測定値とチャンネル名はAPIの応答を優先します。
            </p>
          </div>
        </details>

        <div className="space-y-2 pt-1">
          <button type="submit" className="btn-primary w-full" disabled={busy}>
            {busy ? '実行中…' : 'API接続テスト'}
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="btn-secondary"
              onClick={props.onFetch}
              disabled={busy}
            >
              観測データ取得
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={props.onCsv}
              disabled={busy || !canDownload}
              title={canDownload ? undefined : '先に観測データを取得してください'}
            >
              CSVダウンロード
            </button>
          </div>
        </div>

        <p className="text-[10.5px] leading-relaxed text-ink-mute">
          取得期間は日本時間（JST）で指定します。APIのレートリミット（20回/60秒）に配慮し、連続実行は避けてください。
        </p>
      </form>
    </section>
  );
}
