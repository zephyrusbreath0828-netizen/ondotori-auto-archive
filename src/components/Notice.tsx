import type { ReactNode } from 'react';

type Tone = 'error' | 'warning' | 'info' | 'success';

const TONE: Record<Tone, { wrap: string; bar: string; title: string }> = {
  error: { wrap: 'border-err/25 bg-err/[0.05]', bar: 'bg-err', title: 'text-err' },
  warning: { wrap: 'border-warn/30 bg-warn/[0.06]', bar: 'bg-warn', title: 'text-warn' },
  info: { wrap: 'border-line bg-white', bar: 'bg-ink-mute/40', title: 'text-ink' },
  success: { wrap: 'border-ok/25 bg-ok/[0.05]', bar: 'bg-ok', title: 'text-ok' },
};

interface NoticeProps {
  tone: Tone;
  title: string;
  children?: ReactNode;
  meta?: Array<string | undefined>;
}

export function Notice({ tone, title, children, meta }: NoticeProps) {
  const style = TONE[tone];
  const chips = (meta ?? []).filter((item): item is string => Boolean(item));

  return (
    <div className={`flex overflow-hidden rounded-md border ${style.wrap}`} role={tone === 'error' ? 'alert' : undefined}>
      <div className={`w-[3px] shrink-0 ${style.bar}`} />
      <div className="min-w-0 flex-1 px-4 py-3">
        <p className={`text-[13px] font-bold ${style.title}`}>{title}</p>
        {children && <div className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{children}</div>}
        {chips.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <span
                key={chip}
                className="rounded border border-line bg-white/80 px-1.5 py-0.5 font-mono text-[10.5px] text-ink-mute"
              >
                {chip}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
