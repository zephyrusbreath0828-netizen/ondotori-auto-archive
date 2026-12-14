import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './_lib/http.js';
import { requireSession } from './_lib/auth.js';
import { normaliseSerial } from './_lib/validate.js';
import { readCredentials, wsRequest, WebStorageError } from './_lib/webstorage.js';

interface ChannelPayload {
  num?: string;
  name?: string;
  unit?: string;
  value?: string;
}

interface CurrentResponse {
  devices?: Array<{
    serial?: string;
    model?: string;
    name?: string;
    unixtime?: string;
    battery?: string;
    rssi?: string;
    channel?: ChannelPayload[];
  }>;
}

interface DataResponse {
  serial?: string;
  model?: string;
  name?: string;
  time_diff?: string;
  channel?: ChannelPayload[];
  data?: Array<{ unixtime?: string; 'data-id'?: string; ch1?: string; ch2?: string }>;
}

type StepStatus = 'ok' | 'fail' | 'skip';

interface Step {
  id: string;
  label: string;
  status: StepStatus;
  httpStatus?: number;
  apiCode?: number | string;
  message: string;
}

const toChannel = (channel: ChannelPayload[] | undefined) =>
  (channel ?? []).map((item, index) => ({
    num: String(item.num ?? index),
    name: item.name ?? '',
    unit: item.unit ?? '',
    value: item.value,
  }));

/**
 * API接続テスト
 * 1) API認証  2) 指定機器へのアクセス  3) 正常応答  4) 観測データ取得可否
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['POST'])) return;
  if (!requireSession(req, res)) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const serialResult = normaliseSerial(body.serial);
  if (!serialResult.ok) {
    fail(res, 400, { kind: 'validation', message: serialResult.message });
    return;
  }
  const serial = serialResult.serial;

  const credentials = readCredentials();
  if (!credentials.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D APIの認証情報が不足しています（APIキーだけでは認証できません）。',
      hint: credentials.problems
        .map((problem) => `${problem.name}: ${problem.reason}`)
        .join(' / '),
    });
    return;
  }

  const steps: Step[] = [];
  const checkedAt = new Date().toISOString();

  steps.push({
    id: 'config',
    label: '1. サーバー側の認証情報',
    status: 'ok',
    message: 'APIキー・ログインID・パスワードをサーバー側で読み込みました（画面には表示しません）。',
  });

  // --- 1) 認証 + 2) 機器アクセス + 3) 正常応答 ------------------------
  let current: CurrentResponse;
  try {
    const result = await wsRequest<CurrentResponse>('/devices/current', {
      'api-key': credentials.values.apiKey,
      'login-id': credentials.values.loginId,
      'login-pass': credentials.values.loginPass,
      'remote-serial': [serial],
    });
    current = result.data;

    const device = current.devices?.[0];
    if (!device) {
      steps.push({
        id: 'auth',
        label: '2. API認証と機器アクセス',
        status: 'fail',
        httpStatus: result.httpStatus,
        message: '認証は通りましたが、指定したシリアル番号の機器がアカウント内に見つかりませんでした。',
      });
      steps.push({
        id: 'response',
        label: '3. API応答の内容',
        status: 'skip',
        message: '機器が見つからないため確認できません。',
      });
      steps.push({
        id: 'data',
        label: '4. 観測データの取得可否',
        status: 'skip',
        message: '機器が見つからないため確認できません。',
      });

      ok(res, { ok: false, steps, checkedAt });
      return;
    }

    steps.push({
      id: 'auth',
      label: '2. API認証と機器アクセス',
      status: 'ok',
      httpStatus: result.httpStatus,
      message: `HTTP ${result.httpStatus} / 機器「${device.name ?? ''}」（${device.model ?? '機種不明'} / ${device.serial ?? serial}）にアクセスできました。`,
    });

    const channels = toChannel(device.channel);
    steps.push({
      id: 'response',
      label: '3. API応答の内容',
      status: 'ok',
      httpStatus: result.httpStatus,
      message:
        channels.length > 0
          ? `測定チャンネル ${channels.length}件（${channels
              .map((channel) => `CH${Number(channel.num) + 1}: ${channel.name || '名称なし'}${channel.unit ? ` [${channel.unit}]` : ''}`)
              .join(' / ')}）を確認しました。`
          : '応答は正常ですが、チャンネル情報が空でした。',
    });

    // --- 4) 観測データの取得可否 -------------------------------------
    try {
      const latest = await wsRequest<DataResponse>('/devices/latest-data', {
        'api-key': credentials.values.apiKey,
        'login-id': credentials.values.loginId,
        'login-pass': credentials.values.loginPass,
        'remote-serial': serial,
      });
      const rows = latest.data.data ?? [];

      if (rows.length === 0) {
        steps.push({
          id: 'data',
          label: '4. 観測データの取得可否',
          status: 'fail',
          httpStatus: latest.httpStatus,
          message: 'APIは応答しましたが、この機器の観測データが0件でした。機器の送信設定を確認してください。',
        });
      } else {
        const times = rows
          .map((row) => Number(row.unixtime))
          .filter((value) => Number.isFinite(value));
        steps.push({
          id: 'data',
          label: '4. 観測データの取得可否',
          status: 'ok',
          httpStatus: latest.httpStatus,
          message: `直近データを ${rows.length}件取得しました（最新5件の範囲で応答）。`,
        });

        const deviceInfo = {
          serial: device.serial ?? serial,
          model: device.model ?? '',
          name: device.name ?? '',
          unixtime: device.unixtime ? Number(device.unixtime) : undefined,
          battery: device.battery,
          rssi: device.rssi,
          channels,
        };

        ok(res, {
          ok: steps.every((step) => step.status !== 'fail'),
          steps,
          device: deviceInfo,
          latest: {
            count: rows.length,
            firstUnixtime: times.length > 0 ? Math.min(...times) : undefined,
            lastUnixtime: times.length > 0 ? Math.max(...times) : undefined,
          },
          checkedAt,
        });
        return;
      }
    } catch (error) {
      const wsError = error instanceof WebStorageError ? error : null;
      steps.push({
        id: 'data',
        label: '4. 観測データの取得可否',
        status: 'fail',
        httpStatus: wsError?.httpStatus,
        apiCode: wsError?.apiCode,
        message: wsError?.message ?? '観測データの取得に失敗しました。',
      });
    }

    ok(res, {
      ok: false,
      steps,
      device: {
        serial: device.serial ?? serial,
        model: device.model ?? '',
        name: device.name ?? '',
        unixtime: device.unixtime ? Number(device.unixtime) : undefined,
        battery: device.battery,
        rssi: device.rssi,
        channels,
      },
      checkedAt,
    });
    return;
  } catch (error) {
    const wsError =
      error instanceof WebStorageError
        ? error
        : new WebStorageError('network', 'APIへの接続に失敗しました。');

    steps.push({
      id: 'auth',
      label: '2. API認証と機器アクセス',
      status: 'fail',
      httpStatus: wsError.httpStatus,
      apiCode: wsError.apiCode,
      message: wsError.hint ? `${wsError.message} ${wsError.hint}` : wsError.message,
    });
    steps.push({
      id: 'response',
      label: '3. API応答の内容',
      status: 'skip',
      message: '認証・アクセスに失敗したため確認できません。',
    });
    steps.push({
      id: 'data',
      label: '4. 観測データの取得可否',
      status: 'skip',
      message: '認証・アクセスに失敗したため確認できません。',
    });

    ok(res, { ok: false, steps, checkedAt });
  }
}
