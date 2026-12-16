import { useEffect, useState } from 'react';
import type { DeviceView } from '../types';
import { api } from '../lib/api';
import { Notice } from '../components/Notice';

const EMPTY = { id: '', serialNumber: '', deviceName: '', location: '', ch1Name: '', ch2Name: '' };

/**
 * Supabase 連携の機器（月次アーカイブ／Cron 用）
 * v1.1.1 の「月次CSV出力」はこのセクションを使いません（Supabase 未設定でも動作します）。
 */
export function SupabaseDevices({ enabled }: { enabled: boolean }) {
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
    if (enabled) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  if (!enabled) return null;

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
        setNotice('Supabase の機器情報を更新しました。');
      } else {
        await api.createDevice({
          serialNumber: form.serialNumber,
          deviceName: form.deviceName,
          location: form.location,
          ch1Name: form.ch1Name,
          ch2Name: form.ch2Name,
        });
        setNotice('Supabase に機器を登録しました。');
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
    <section className="card">
      <header className="border-b border-line px-5 py-3.5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] font-bold text-accent">03</span>
          <h2 className="text-[13px] font-bold tracking-tight text-ink">Supabase 連携の機器（月次アーカイブ用）</h2>
        </div>
        <p className="mt-0.5 text-[11px] text-ink-mute">
          「月次アーカイブ」「取得履歴」で使う機器です。月次CSV出力は上の一覧だけを使うため、ここが空でも動作します。
        </p>
      </header>

      <div className="space-y-4 px-5 py-4">
        {error && <Notice tone="error" title={error} />}
        {notice && <Notice tone="success" title={notice} />}

        <form
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div>
            <label htmlFor="sb-name" className="label">機器名称</label>
            <input id="sb-name" className="input" value={form.deviceName} onChange={(event) => setForm({ ...form, deviceName: event.target.value })} required />
          </div>
          <div>
            <label htmlFor="sb-serial" className="label">シリアル番号（8文字）</label>
            <input
              id="sb-serial"
              className="input font-mono"
              value={form.serialNumber}
              onChange={(event) => setForm({ ...form, serialNumber: event.target.value.toUpperCase() })}
              maxLength={8}
              readOnly={editing}
              required
            />
          </div>
          <div>
            <label htmlFor="sb-loc" className="label">設置場所</label>
            <input id="sb-loc" className="input" value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} />
          </div>
          <div>
            <label htmlFor="sb-ch1" className="label">CH1名称</label>
            <input id="sb-ch1" className="input" value={form.ch1Name} onChange={(event) => setForm({ ...form, ch1Name: event.target.value })} />
          </div>
          <div>
            <label htmlFor="sb-ch2" className="label">CH2名称</label>
            <input id="sb-ch2" className="input" value={form.ch2Name} onChange={(event) => setForm({ ...form, ch2Name: event.target.value })} />
          </div>
          <div className="flex items-end gap-2">
            <button type="submit" className="btn-primary h-9 flex-1 text-[12.5px]" disabled={busy}>
              {busy ? '保存中…' : editing ? '更新する' : '登録する'}
            </button>
            {editing && (
              <button type="button" className="btn-secondary h-9 px-3 text-[12px]" onClick={() => setForm({ ...EMPTY })} disabled={busy}>
                取消
              </button>
            )}
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="border-b border-line">
                <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器</th>
                <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル</th>
                <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CH名称</th>
                <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">設置場所</th>
                <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id} className="border-b border-line/60 last:border-0">
                  <td className="py-2.5 text-[12.5px]">
                    {device.deviceName}
                    {!device.enabled && <span className="ml-2 text-[10.5px] text-ink-mute">（無効）</span>}
                  </td>
                  <td className="num py-2.5 text-[12px] text-ink-soft">{device.serialNumber}</td>
                  <td className="py-2.5 text-[11.5px] text-ink-soft">{device.ch1Name || 'CH1'} / {device.ch2Name || 'CH2'}</td>
                  <td className="py-2.5 text-[11.5px] text-ink-soft">{device.location || '—'}</td>
                  <td className="py-2.5 text-right">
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
                      <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" disabled={busy} onClick={() => void toggle(device)}>
                        {device.enabled ? '無効化' : '有効化'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {devices.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[12.5px] text-ink-mute">
                    登録はありません（月次CSV出力には影響しません）。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
