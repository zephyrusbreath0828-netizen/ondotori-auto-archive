export function Brand({ subtitle = true }: { subtitle?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-ink font-mono text-[10px] font-bold tracking-wider text-white">
        OAA
      </div>
      <div className="min-w-0">
        <p className="truncate text-[15px] font-bold leading-tight tracking-tightest text-ink">
          Ondotori Auto Archive
        </p>
        {subtitle && (
          <p className="truncate font-mono text-[9.5px] uppercase tracking-[0.2em] text-ink-mute">
            T&amp;D WebStorage API Connection Test
          </p>
        )}
      </div>
    </div>
  );
}
