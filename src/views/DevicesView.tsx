import { useEffect, useState } from 'react';
import type { DeviceView } from '../types';
import { api } from '../lib/api';
import { Notice } from '../components/Notice';

const EMPTY = { id: '', serialNumber: '', deviceName: '', location: '', ch1Name: '', ch2Name: '' };

export function DevicesView() {
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [form, setForm] = useState({ ...EMPTY });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      const result = await api.devices();
      setDevices(result.devices);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '機器一覧の取得に失敗しました。');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const editing = form.id !== '';

  const submit = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (editing) {
        await api.updateDevice({
          id: form.id,
          deviceName: form.deviceName,
          location: form.location,
          ch1Name: form.ch1Name,
          ch2Name: form.ch2Name,
        });
        setNotice('機器情報を更新しました。');
      } else {
        await api.createDevice({
          serialNumber: form.serialNumber,
          deviceName: form.deviceName,
          location: form.location,
          ch1Name: form.ch1Name,
          ch2Name: form.ch2Name,
        });
        setNotice('機器を登録しました。');
      }
      setForm({ ...EMPTY });
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (device: DeviceView) => {
    setBusy(true);
    setError(null);
    try {
      await api.updateDevice({ id: device.id, enabled: !device.enabled });
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '更新に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">機器管理</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          TR-71wb を登録します。有効な機器が毎月1日の自動取得と手動取得の対象になります。
        </p>
      </div>

      {error && <Notice tone="error" title={error} />}
      {notice && <Notice tone="success" title={notice} />}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,392px)_1fr]">
        <section className="card">
          <header className="border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">01</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">{editing ? '機器を編集' : '機器を追加'}</h2>
            </div>
          </header>
          <form
            className="space-y-3.5 px-5 py-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div>
              <label htmlFor="d-name" className="label">機器名称 <span className="text-accent">必須</span></label>
              <input
                id="d-name"
                className="input font-sans"
                placeholder="例: 第1ハウス 温度計"
                value={form.deviceName}
                onChange={(event) => setForm({ ...form, deviceName: event.target.value })}
                maxLength={64}
                required
              />
            </div>
            <div>
              <label htmlFor="d-serial" className="label">シリアル番号 <span className="text-accent">必須</span></label>
              <input
                id="d-serial"
                className="input tracking-[0.08em]"
                placeholder="52120001"
                value={form.serialNumber}
                onChange={(event) => setForm({ ...form, serialNumber: event.target.value.toUpperCase() })}
                maxLength={8}
                readOnly={editing}
                required
              />
              <p className="mt-1 text-[10.5px] text-ink-mute">8文字の英数字。接続テストに成功した機器はそのまま引継げます。</p>
            </div>
            <div>
              <label htmlFor="d-loc" className="label">設置場所</label>
              <input
                id="d-loc"
                className="input font-sans"
                placeholder="例: 第1ハウス 北側"
                value={form.location}
                onChange={(event) => setForm({ ...form, location: event.target.value })}
                maxLength={64}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="d-ch1" className="label">CH1名称</label>
                <input
                  id="d-ch1"
                  className="input font-sans"
                  placeholder="気温"
                  value={form.ch1Name}
                  onChange={(event) => setForm({ ...form, ch1Name: event.target.value })}
                  maxLength={32}
                />
              </div>
              <div>
                <label htmlFor="d-ch2" className="label">CH2名称</label>
                <input
                  id="d-ch2"
                  className="input font-sans"
                  placeholder="地温"
                  value={form.ch2Name}
                  onChange={(event) => setForm({ ...form, ch2Name: event.target.value })}
                  maxLength={32}
                />
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button type="submit" className="btn-primary flex-1" disabled={busy}>
                {busy ? '保存中…' : editing ? '更新する' : '登録する'}
              </button>
              {editing && (
                <button type="button" className="btn-secondary" onClick={() => setForm({ ...EMPTY })} disabled={busy}>
                  取消
                </button>
              )}
            </div>
          </form>
        </section>

        <section className="card overflow-x-auto">
          <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">02</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">登録機器</h2>
            </div>
            <span className="font-mono text-[10.5px] text-ink-mute">
              {devices.filter((device) => device.enabled).length} / {devices.length} 有効
            </span>
          </header>
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="border-b border-line bg-paper/60">
                <th className="px-5 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CH名称</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">設置場所</th>
                <th className="px-5 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id} className={`border-b border-line/60 last:border-0 ${device.enabled ? '' : 'bg-paper/40'}`}>
                  <td className="px-5 py-2.5 text-[12.5px]">
                    {device.deviceName}
                    {!device.enabled && <span className="ml-2 text-[10.5px] text-ink-mute">（無効）</span>}
                  </td>
                  <td className="num px-3 py-2.5 text-[12px] text-ink-soft">{device.serialNumber}</td>
                  <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">
                    {device.ch1Name || 'CH1'} / {device.ch2Name || 'CH2'}
                  </td>
                  <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">{device.location || '—'}</td>
                  <td className="px-5 py-2.5 text-right">
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        className="btn-ghost h-7 px-2 text-[11.5px]"
                        disabled={busy}
                        onClick={() =>
                          setForm({
                            id: device.id,
                            serialNumber: device.serialNumber,
                            deviceName: device.deviceName,
                            location: device.location,
                            ch1Name: device.ch1Name,
                            ch2Name: device.ch2Name,
                          })
                        }
                      >
                        編集
                      </button>
                      <button
                        type="button"
                        className="btn-ghost h-7 px-2 text-[11.5px]"
                        disabled={busy}
                        onClick={() => void toggle(device)}
                      >
                        {device.enabled ? '無効化' : '有効化'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {devices.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-[12.5px] text-ink-mute">
                    まだ機器が登録されていません。左のフォームから追加してください。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
