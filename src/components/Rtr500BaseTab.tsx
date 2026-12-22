/**
 * v1.7.0: 機器管理「親機管理」タブ
 * 親機（RTR500BW／RTR500BM／RTR500BC／RTR-500シリーズの親機）を登録・編集する。
 * 保存先は Upstash Redis（既存の永続化機構）。観測データやBoxのファイルは変更しない。
 */
import { useState } from 'react';
import { api } from '../lib/api';
import { Notice } from './Notice';
import {
  METHOD_LABEL,
  RTR500_BASE_MODELS,
  RTR500_METHODS,
  findBaseModel,
  methodLabel,
  type Rtr500BaseView,
  type Rtr500Method,
  type Rtr500UnitsResponse,
} from '../lib/rtr500';

interface Props {
  units: Rtr500UnitsResponse | null;
  error: string | null;
  onReload: () => void;
  onUnits: (units: Rtr500UnitsResponse) => void;
}

interface FormState {
  id: string;
  name: string;
  model: string;
  serial: string;
  method: Rtr500Method;
  note: string;
}

const EMPTY: FormState = { id: '', name: '', model: 'RTR500BW', serial: '', method: 'https', note: '' };

export function Rtr500BaseTab({ units, error, onReload, onUnits }: Props) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const bases = units?.bases ?? [];
  const links = units?.links ?? [];
  const editing = form.id !== '';
  const modelSpec = findBaseModel(form.model);

  const beginEdit = (base: Rtr500BaseView) => {
    setForm({ id: base.id, name: base.name, model: base.model, serial: base.serial, method: base.method, note: base.note });
    setFormError(null);
    setInfo(null);
  };

  const save = async () => {
    setFormError(null);
    setActionError(null);
    setInfo(null);
    if (!form.name.trim()) return setFormError('親機名を入力してください（例: 神山ハウス親機）。');
    if (!/^[0-9A-Z]{8}$/.test(form.serial.trim().toUpperCase())) {
      return setFormError('親機シリアル番号は8文字の英数字で入力してください（例: 585822AC）。');
    }
    setBusy(true);
    try {
      const result = await api.rtr500SaveBase({
        id: form.id || undefined,
        name: form.name.trim(),
        model: form.model,
        serial: form.serial.trim().toUpperCase(),
        method: form.method,
        note: form.note.trim(),
      });
      onUnits(result.units);
      setInfo(editing ? `親機「${result.base.name}」を更新しました。` : `親機「${result.base.name}」（${result.base.serial}）を登録しました。`);
      setForm(EMPTY);
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : '親機を保存できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (base: Rtr500BaseView) => {
    if (!window.confirm(`親機「${base.name}」（${base.serial}）の登録を解除します。\n観測データやBoxのファイルは削除しません。よろしいですか？`)) return;
    setActionError(null);
    setInfo(null);
    setBusy(true);
    try {
      const result = await api.rtr500DeleteBase(base.id);
      onUnits(result.units);
      setInfo(`親機「${result.name}」の登録を解除しました。この親機に紐付いていた子機は「親機未設定」になります。`);
      if (form.id === base.id) setForm(EMPTY);
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : '親機の登録を解除できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <Notice tone="info" title="この画面での手順">
        <ol className="ml-4 list-decimal space-y-0.5">
          <li>ここで親機（データを受け取る装置）を登録します。</li>
          <li>「機器一覧」タブで子機を編集し、「親機設定」でこの親機を選びます。</li>
          <li>「機器一覧」の「取得診断」でデータを取得できるか確認します。</li>
          <li>正常に取得できたら、ホーム画面の月次バックアップを実行します。</li>
        </ol>
      </Notice>

      {error && <Notice tone="error" title="親機情報を読み込めませんでした">{error}</Notice>}
      {actionError && <Notice tone="error" title="エラー">{actionError}</Notice>}
      {info && <Notice tone="info" title="状況">{info}</Notice>}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,420px)_1fr]">
        <section className="card" aria-label="親機を登録">
          <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <h2 className="text-[13px] font-bold tracking-tight text-ink">{editing ? '親機を編集' : '親機を登録'}</h2>
            {editing && (
              <button type="button" className="btn-ghost h-8 px-2 text-[11.5px]" onClick={() => { setForm(EMPTY); setFormError(null); }}>
                新規登録に戻る
              </button>
            )}
          </header>
          <form
            className="space-y-3.5 px-5 py-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div>
              <label htmlFor="b-name" className="label">親機名 <span className="text-accent">必須</span></label>
              <input
                id="b-name"
                className="input font-sans"
                placeholder="例: 神山ハウス親機"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                maxLength={40}
                required
              />
              <p className="mt-1 text-[10.5px] text-ink-mute">画面に表示する名前です。自由に付けてください。</p>
            </div>
            <div>
              <label htmlFor="b-model" className="label">親機型式 <span className="text-accent">必須</span></label>
              <select id="b-model" className="input px-2" value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })}>
                {RTR500_BASE_MODELS.map((spec) => (
                  <option key={spec.id} value={spec.id}>{spec.label}</option>
                ))}
              </select>
              <p className="mt-1 text-[10.5px] leading-relaxed text-ink-mute">{modelSpec?.note ?? ''}</p>
            </div>
            <div>
              <label htmlFor="b-serial" className="label">親機シリアル番号 <span className="text-accent">必須</span></label>
              <input
                id="b-serial"
                className="input font-mono tracking-[0.08em]"
                placeholder="585822AC"
                value={form.serial}
                onChange={(event) => setForm({ ...form, serial: event.target.value.toUpperCase() })}
                maxLength={8}
                required
              />
              <p className="mt-1 text-[10.5px] text-ink-mute">8文字の英数字。同じシリアル番号は1台として扱います（重複登録はできません）。</p>
            </div>
            <div>
              <label htmlFor="b-method" className="label">通信方式</label>
              <select
                id="b-method"
                className="input px-2"
                value={form.method}
                onChange={(event) => setForm({ ...form, method: event.target.value as Rtr500Method })}
              >
                {RTR500_METHODS.map((method) => (
                  <option key={method} value={method}>{METHOD_LABEL[method]}</option>
                ))}
              </select>
              <p className="mt-1 text-[10.5px] leading-relaxed text-ink-mute">
                WebStorageへデータを送る方法です。RTR500B専用APIは HTTPS 送信のみ対応します（FTPは取得できません）。
                わからない場合は「不明（未確認）」のままにし、取得診断で確認してください。
              </p>
            </div>
            <div>
              <label htmlFor="b-note" className="label">備考</label>
              <input
                id="b-note"
                className="input font-sans"
                placeholder="例: 本館屋上に設置"
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
                maxLength={200}
              />
            </div>
            {formError && <p className="text-[11.5px] text-err">{formError}</p>}
            <div className="flex gap-2 pt-1">
              <button type="submit" className="btn-primary flex-1" disabled={busy}>
                {busy ? '保存しています…' : editing ? '更新する' : '登録する'}
              </button>
            </div>
          </form>
        </section>

        <section className="card overflow-x-auto" aria-label="登録済みの親機">
          <header className="flex items-center justify-between border-b border-line px-5 py-3">
            <h2 className="text-[13px] font-bold tracking-tight text-ink">
              登録済みの親機 <span className="num text-[12px] text-ink-mute">{bases.length}台</span>
            </h2>
            <button type="button" className="btn-ghost h-8 px-2 text-[11.5px]" onClick={onReload} disabled={busy}>
              再読み込み
            </button>
          </header>
          {bases.length === 0 ? (
            <p className="px-5 py-10 text-center text-[12.5px] text-ink-mute">
              まだ親機が登録されていません。左の「親機を登録」から、RTR500BW などの親機を登録してください。
            </p>
          ) : (
            <table className="w-full min-w-[760px] text-left">
              <thead>
                <tr className="border-b border-line bg-paper/60">
                  <th className="px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">親機名</th>
                  <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">型式</th>
                  <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル番号</th>
                  <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">通信方式</th>
                  <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">関連子機</th>
                  <th className="px-4 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
                </tr>
              </thead>
              <tbody>
                {bases.map((base) => {
                  const children = links.filter((link) => link.baseSerial === base.serial);
                  const spec = findBaseModel(base.model);
                  return (
                    <tr key={base.id} className="border-b border-line/60 align-top last:border-0">
                      <td className="px-4 py-2.5 text-[12.5px] text-ink">
                        {base.name}
                        {base.note && <p className="text-[10px] leading-snug text-ink-mute">{base.note}</p>}
                      </td>
                      <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">{spec?.label ?? base.model}</td>
                      <td className="num px-3 py-2.5 font-mono text-[11.5px] text-ink-soft">{base.serial}</td>
                      <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">
                        {methodLabel(base.method)}
                        {spec && !spec.api && <p className="text-[10px] text-warn">専用API対象外</p>}
                      </td>
                      <td className="num px-3 py-2.5 text-[11.5px] text-ink-soft">{children.length}台</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => beginEdit(base)} disabled={busy}>
                          編集
                        </button>
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px] text-err" onClick={() => void remove(base)} disabled={busy}>
                          登録解除
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}
