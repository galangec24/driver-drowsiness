import { useEffect, useMemo, useRef, useState } from 'react';

/** What a log line is, for colour and the "errors only" filter. */
export type LineKind = 'step' | 'error' | 'warn' | 'ok' | 'metric' | 'data' | 'plain';

const STEP_RE = /^▶ Step (\d+)\/(\d+): (.*)$/;

/** Classify one worker log line (training runner steps, Python script output, pino JSON). */
export function classifyLine(line: string): LineKind {
  const s = line.trim();
  if (STEP_RE.test(s) || s.startsWith('== ')) return 'step';
  if (/^✖|Traceback|^\s*File "|Error\b|error:|\bfailed\b(?!,? 0)|Exception|exit code [1-9]/i.test(s)) {
    // "processed 4, failed 0" is a success, not an error.
    if (/\bfailed 0\b/.test(s)) return 'ok';
    return 'error';
  }
  if (/^warn|warning|deprecat/i.test(s)) return 'warn';
  if (/^✔|\b(done|saved|wrote|succeeded|imported|processed)\b/i.test(s)) return 'ok';
  if (/\b(acc|accuracy|roc_auc|recall|val|test|threshold|FA\/h|per_hour)\b/i.test(s) && /\d/.test(s)) return 'metric';
  if (/^[{[]/.test(s)) return 'data';
  return 'plain';
}

/** Current step from "▶ Step i/n: label" lines (the last one wins). */
export function currentStep(lines: string[]): { index: number; total: number; label: string } | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = STEP_RE.exec(lines[i]?.trim() ?? '');
    if (m) return { index: Number(m[1]), total: Number(m[2]), label: m[3] ?? '' };
  }
  return null;
}

// Fixed colours (arbitrary values): a terminal stays dark in the light theme too, and the light
// theme's overrides of named colour classes don't apply to these.
const KIND_STYLE: Record<LineKind, string> = {
  step: 'text-[#67e8f9] font-semibold',
  error: 'text-[#fca5a5]',
  warn: 'text-[#fcd34d]',
  ok: 'text-[#86efac]',
  metric: 'text-[#c4b5fd]',
  data: 'text-[#94a3b8]',
  plain: 'text-[#e2e8f0]',
};

const STATE_STYLE = {
  running: { dot: 'bg-[#34d399]', text: 'text-[#6ee7b7]', label: 'LIVE' },
  queued: { dot: 'bg-[#fbbf24]', text: 'text-[#fcd34d]', label: 'QUEUED' },
  succeeded: { dot: 'bg-[#34d399]', text: 'text-[#86efac]', label: 'DONE' },
  failed: { dot: 'bg-[#f87171]', text: 'text-[#fca5a5]', label: 'FAILED' },
  cancelled: { dot: 'bg-[#94a3b8]', text: 'text-[#cbd5e1]', label: 'CANCELLED' },
} as const;

export type TerminalState = keyof typeof STATE_STYLE;

interface Props {
  text: string;
  title: string;
  state: TerminalState;
  /** File name for "Download" (without extension). */
  fileName?: string;
  emptyText?: string;
}

function ToolButton({
  onClick,
  active,
  children,
  label,
}: {
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={`rounded-md px-2 py-1 font-mono text-[11px] transition-colors active:translate-y-px ${
        active ? 'bg-[#334155] text-[#f8fafc]' : 'text-[#94a3b8] hover:bg-[#1e293b] hover:text-[#e2e8f0]'
      }`}
    >
      {children}
    </button>
  );
}

/** A terminal-style live log: coloured lines, step progress, follow mode, copy and download. */
export function TerminalLog({ text, title, state, fileName = 'job', emptyText = 'Waiting for the worker…' }: Props) {
  const lines = useMemo(() => text.replace(/\r/g, '').split('\n'), [text]);
  // Drop the blank lines the runner puts around step headers at the very start/end.
  const shown = useMemo(() => {
    const all = lines.map((l, i) => ({ n: i + 1, text: l, kind: classifyLine(l) }));
    while (all.length && !all[0]?.text.trim()) all.shift();
    while (all.length && !all[all.length - 1]?.text.trim()) all.pop();
    return all;
  }, [lines]);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const live = state === 'running' || state === 'queued';
  const step = currentStep(lines);
  const errors = shown.filter((l) => l.kind === 'error').length;
  const visible = errorsOnly ? shown.filter((l) => l.kind === 'error' || l.kind === 'warn') : shown;
  const st = STATE_STYLE[state];

  // Follow new output unless the reader scrolled up to read something.
  useEffect(() => {
    const el = body.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [text, follow, errorsOnly]);
  const onScroll = () => {
    const el = body.current;
    if (!el) return;
    setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const progress = step
    ? state === 'succeeded'
      ? 1
      : (step.index - (live ? 0.5 : 0)) / step.total
    : state === 'succeeded'
      ? 1
      : 0;

  return (
    <div className="overflow-hidden rounded-xl border border-[#1e293b] bg-[#0b1120] shadow-depth-2">
      {/* Title bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1e293b] bg-[#111827] px-3 py-2">
        <span className="flex gap-1.5" aria-hidden>
          <span className="h-3 w-3 rounded-full bg-[#ff5f57]" />
          <span className="h-3 w-3 rounded-full bg-[#febc2e]" />
          <span className="h-3 w-3 rounded-full bg-[#28c840]" />
        </span>
        <span className="ml-1 truncate font-mono text-xs text-[#cbd5e1]">
          worker <span className="text-[#475569]">›</span> {title}
        </span>
        <span className={`ml-auto inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold ${st.text}`}>
          <span className={`h-2 w-2 rounded-full ${st.dot} ${live ? 'animate-pulse' : ''}`} />
          {st.label}
        </span>
      </div>

      {/* Step progress: where the job is, without reading the log */}
      {(step || live) && (
        <div className="border-b border-[#1e293b] px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-3 font-mono text-[11px]">
            <span className="truncate text-[#94a3b8]">
              {step ? (
                <>
                  <span className="text-[#67e8f9]">
                    Step {step.index}/{step.total}
                  </span>{' '}
                  {step.label}
                </>
              ) : (
                'Starting…'
              )}
            </span>
            <span className="shrink-0 text-[#64748b]">
              {shown.length} lines{errors ? ` · ${errors} error${errors > 1 ? 's' : ''}` : ''}
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-[#1e293b]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                state === 'failed' ? 'bg-[#f87171]' : 'bg-gradient-to-r from-[#6366f1] to-[#22d3ee]'
              }`}
              style={{ width: `${Math.max(4, progress * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[#1e293b] px-2 py-1">
        <ToolButton label="Show errors and warnings only" active={errorsOnly} onClick={() => setErrorsOnly((v) => !v)}>
          {errorsOnly ? '● errors only' : '○ errors only'}
        </ToolButton>
        <ToolButton label="Follow new output" active={follow} onClick={() => setFollow((v) => !v)}>
          {follow ? '● follow' : '○ follow'}
        </ToolButton>
        <span className="ml-auto" />
        <ToolButton label="Copy log" onClick={() => void copy()}>
          {copied ? 'copied ✓' : 'copy'}
        </ToolButton>
        <ToolButton label="Download log" onClick={download}>
          download .log
        </ToolButton>
      </div>

      {/* Body */}
      <div className="relative">
        <div
          ref={body}
          onScroll={onScroll}
          role="log"
          aria-live="polite"
          aria-label={`${title} log`}
          data-testid="job-log"
          className="max-h-96 overflow-auto py-2 font-mono text-xs leading-relaxed"
        >
          {visible.length === 0 ? (
            <p className="px-3 text-[#64748b]">
              <span className="text-[#34d399]">$</span> {errorsOnly && shown.length ? 'No errors or warnings.' : emptyText}
              {live && <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse bg-[#e2e8f0] align-middle" />}
            </p>
          ) : (
            visible.map((l) => (
              <div
                key={l.n}
                className={`flex gap-3 px-3 hover:bg-[#ffffff08] ${l.kind === 'step' ? 'mt-2 border-t border-[#1e293b] pt-2 first:mt-0 first:border-t-0 first:pt-0' : ''} ${l.kind === 'error' ? 'bg-[#7f1d1d33]' : ''}`}
              >
                <span className="w-8 shrink-0 select-none text-right text-[#475569]">{l.n}</span>
                <span className={`min-w-0 whitespace-pre-wrap break-words ${KIND_STYLE[l.kind]}`}>{l.text || ' '}</span>
              </div>
            ))
          )}
          {live && visible.length > 0 && (
            <div className="flex gap-3 px-3">
              <span className="w-8 shrink-0" />
              <span className="inline-block h-3.5 w-1.5 animate-pulse bg-[#e2e8f0]" aria-hidden />
            </div>
          )}
        </div>
        {!follow && (
          <button
            type="button"
            onClick={() => setFollow(true)}
            className="absolute bottom-3 right-4 rounded-full bg-[#6366f1] px-3 py-1 font-mono text-[11px] font-semibold text-[#ffffff] shadow-glow active:translate-y-px"
          >
            ↓ Latest
          </button>
        )}
      </div>
    </div>
  );
}
