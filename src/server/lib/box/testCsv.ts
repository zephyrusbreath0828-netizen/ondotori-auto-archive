import { createHash } from 'node:crypto';

/**
 * Box 接続テスト用の CSV。実在の観測データは一切含まない（架空の測定値）。
 * 文字コードは Excel で開けるよう UTF-8 BOM 付き、改行は CRLF。
 */
export const BOX_TEST_FILE_BASE = 'ondotori_box_connection_test.csv';

const ROWS: Array<[string, string, string, string, string]> = [
  ['2020-01-01 00:00', 'テスト機器A', '温度', '20.0', '℃'],
  ['2020-01-01 01:00', 'テスト機器A', '温度', '20.4', '℃'],
  ['2020-01-01 02:00', 'テスト機器A', '温度', '19.8', '℃'],
  ['2020-01-01 00:00', 'テスト機器B', '水温', '12.5', '℃'],
  ['2020-01-01 01:00', 'テスト機器B', '水温', '12.3', '℃'],
  ['2020-01-01 02:00', 'テスト機器B', '水温', '12.4', '℃'],
];

export interface TestCsv {
  /** 基本のファイル名（同名ファイルが既にある場合は時刻付きの名前に変える） */
  fileName: string;
  text: string;
  sha1: string;
  bytes: number;
}

export function buildTestCsv(now: Date): TestCsv {
  const lines = [
    '# Ondotori Auto Archive / Box 接続テスト用のダミーファイルです。',
    '# 架空の測定値のみで、実際の観測データは含まれていません。',
    `# 生成日時: ${now.toISOString()}`,
    '日時,機器名,チャンネル,測定値,単位',
    ...ROWS.map((row) => row.join(',')),
  ];
  const text = `\uFEFF${lines.join('\r\n')}\r\n`;
  const buffer = Buffer.from(text, 'utf8');
  return {
    fileName: BOX_TEST_FILE_BASE,
    text,
    sha1: createHash('sha1').update(buffer).digest('hex'),
    bytes: buffer.byteLength,
  };
}

/** 同名ファイルがあるときの代替名（上書きはせず、必ず新しいファイルとして作る） */
export function timestampedTestFileName(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `ondotori_box_connection_test_${stamp}Z.csv`;
}

export function sha1Hex(buffer: Buffer | Uint8Array): string {
  return createHash('sha1').update(buffer).digest('hex');
}
