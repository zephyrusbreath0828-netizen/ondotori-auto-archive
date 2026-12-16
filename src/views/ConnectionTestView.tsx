import { useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import { buildObservationCsv, csvFileName, downloadCsv } from '../lib/csv';
import { localInputToUnix, toLocalInputValue } from '../lib/format';
import type { ApiErrorPayload, AppStatus, MonthlyDevice, ObservationResult, TestResult } from '../types';
import { DeviceForm } from '../components/DeviceForm';
import { Notice } from '../components/Notice';
import { ObservationTable } from '../components/ObservationTable';
import { StatusPanel } from '../components/StatusPanel';
import type { TabKey } from '../components/Tabs';
import { deviceOptionLabel, loadDevices } from '../lib/deviceStore';
import { groupDevicesBySeries } from '../lib/seriesResolve';

const SERIAL_PATTERN = /^[0-9A-Z]{8}$/;

function toErrorPayload(error: unknown): ApiErrorPayload {
  if (error instanceof ApiClientError) {
    return { kind: error.kind, message: error.message, httpStatus: error.httpStatus, apiCode: error.apiCode, hint: error.hint };
  }
  return { kind: 'network', message: error instanceof Error ? error.message : '不明なエラーが発生しました。' };
}

export function ConnectionTestView({ onNavigate }: { onNavigate: (tab: TabKey) => void }) {
  const [status, setStatus] = useState<AppStatus>('idle');
  const [error, setError] = useState<ApiErrorPayload | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [observation, setObservation] = useState<ObservationResult | null>(null);
  const [registered, setRegistered] = useState(false);
  const [registering, setRegistering] = useState(false);

  const [deviceName, setDeviceName] = useState('');
  const [serial, setSerial] = useState('');
  const [location, setLocation] = useState('');
  const [ch1Name, setCh1Name] = useState('');
  const [ch2Name, setCh2Name] = useState('');
  const [from, setFrom] = useState(() => toLocalInputValue(new Date(Date.now() - 24 * 3600 * 1000)));
  const [to, setTo] = useState(() => toLocalInputValue(new Date()));
  const [deviceOptions] = useState<MonthlyDevice[]>(() => loadDevices());

  const busy = status === 'testing' || status === 'fetching';
  const pickedSerial = deviceOptions.some((device) => device.serialNumber === serial.trim().toUpperCase())
    ? serial.trim().toUpperCase()
    : '';

  const pickDevice = (value: string) => {
    const device = deviceOptions.find((item) => item.id === value);
    if (!device) {
      setSerial('');
      return;
    }
    setSerial(device.serialNumber);
    setDeviceName((current) => current || device.deviceName);
    setLocation((current) => current || device.location);
    setCh1Name((current) => current || device.channels[0]?.label || '');
    setCh2Name((current) => current || device.channels[1]?.label || '');
  };

  const validateSerial = (): string | null => {
    const value = serial.trim().toUpperCase();
    if (!SERIAL_PATTERN.test(value)) {
      setError({ kind: 'validation', message: 'シリアル番号は8文字の英数字で入力してください（例: 5234177B）。' });
      return null;
    }
    return value;
  };

  const handleTest = async () => {
    if (busy) return;
    const target = validateSerial();
    if (!target) return;
    setError(null);
    setRegistered(false);
    setStatus('testing');
    try {
      const result = await api.testConnection(target);
      setTestResult(result);
      setStatus(result.ok ? 'test_success' : 'test_failed');
    } catch (caught) {
      const payload = toErrorPayload(caught);
      setError(payload);
      setStatus('test_failed');
    }
  };

  const handleFetch = async () => {
    if (busy) return;
    const target = validateSerial();
    if (!target) return;
    const fromUnix = localInputToUnix(from);
    const toUnix = localInputToUnix(to);
    if (fromUnix === null || toUnix === null) {
      setError({ kind: 'validation', message: '取得期間の日時を正しく入力してください。' });
      return;
    }
    if (fromUnix >= toUnix) {
      setError({ kind: 'validation', message: '取得開始日時は取得終了日時より前に設定してください。' });
      return;
    }
    setError(null);
    setStatus('fetching');
    try {
      const result = await api.observations({ serial: target, from: fromUnix, to: toUnix });
      setObservation(result);
      setStatus('fetch_success');
    } catch (caught) {
      setError(toErrorPayload(caught));
      setStatus('fetch_failed');
    }
  };

  const handleCsv = () => {
    if (!observation || observation.rows.length === 0) return;
    downloadCsv(csvFileName(observation), buildObservationCsv(observation));
  };

  const handleRegister = async () => {
    const target = validateSerial();
    if (!target) return;
    setRegistering(true);
    setError(null);
    try {
      await api.createDevice({
        serialNumber: target,
        deviceName: deviceName.trim() || `TR-71wb ${target}`,
        location: location.trim(),
        ch1Name: ch1Name.trim(),
        ch2Name: ch2Name.trim(),
      });
      setRegistered(true);
    } catch (caught) {
      setError(toErrorPayload(caught));
    } finally {
      setRegistering(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">接続テスト</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          公式API経由で TR7シリーズ（TR-71wb / TR-71nw / TR-72wb）の観測データを取得します。値は実データのみを表示し、欠損値は補完しません。
        </p>
      </div>

      {error && (
        <Notice
          tone="error"
          title={error.message}
          meta={[
            error.httpStatus !== undefined ? `HTTP ${error.httpStatus}` : undefined,
            error.apiCode !== undefined ? `API code ${error.apiCode}` : undefined,
          ]}
        >
          {error.hint ?? null}
        </Notice>
      )}

      {registered && (
        <Notice tone="success" title="機器を登録しました">
          登録内容は「機器管理」から編集できます。
          <button type="button" className="ml-2 underline" onClick={() => onNavigate('devices')}>
            機器管理を開く
          </button>
        </Notice>
      )}

      {testResult?.ok && !registered && (
        <Notice tone="info" title="この機器をアーカイブ対象として登録できます">
          接続テストに成功した機器を、そのまま月次自動取得の対象に追加します。
          <button
            type="button"
            className="btn-secondary ml-3 h-8 px-2.5 text-[12px]"
            disabled={registering}
            onClick={handleRegister}
          >
            {registering ? '登録中…' : 'この機器を登録する'}
          </button>
        </Notice>
      )}

      <div className="card px-5 py-4">
        <label htmlFor="device-pick" className="label">登録機器から選ぶ</label>
        <select
          id="device-pick"
          className="input px-2"
          value={deviceOptions.find((device) => device.serialNumber === pickedSerial)?.id ?? ''}
          onChange={(event) => pickDevice(event.target.value)}
          disabled={deviceOptions.length === 0 || busy}
        >
          <option value="">
            {deviceOptions.length === 0 ? '登録機器がありません（下の欄に直接入力）' : '選択するとシリアル番号が入ります'}
          </option>
          {groupDevicesBySeries(deviceOptions).map((group) => (
            <optgroup key={group.id} label={`${group.label}（${group.devices.length}台）`}>
              {group.devices.map((device) => (
                <option key={device.id} value={device.id}>
                  {deviceOptionLabel(device)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <p className="mt-1 text-[10.5px] text-ink-mute">
          登録のない機器を調べる場合は、下の「シリアル番号」欄に直接入力してください。
        </p>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,392px)_1fr]">
        <DeviceForm
          deviceName={deviceName}
          serial={serial}
          from={from}
          to={to}
          location={location}
          ch1Name={ch1Name}
          ch2Name={ch2Name}
          busy={busy}
          canDownload={Boolean(observation && observation.rows.length > 0)}
          onDeviceNameChange={setDeviceName}
          onSerialChange={setSerial}
          onFromChange={setFrom}
          onToChange={setTo}
          onLocationChange={setLocation}
          onCh1NameChange={setCh1Name}
          onCh2NameChange={setCh2Name}
          onTest={handleTest}
          onFetch={handleFetch}
          onCsv={handleCsv}
        />
        <StatusPanel status={status} result={testResult} />
      </div>

      <ObservationTable result={observation} fallbackName={deviceName} onDownload={handleCsv} />
    </div>
  );
}
