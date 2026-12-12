import { useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../hooks/useNow';

/** What a log line is, for colour and the "errors only" filter. */
export type LineKind = 'step' | 'error' | 'warn' | 'ok' | 'metric' | 'data' | 'plain';

const STEP_RE = /^▶ Step (\d+)\/(\d+): (.*)$/;
// The training runner ends step / result lines with " @ <ISO time>" (2026-12-12 on). Older logs don't.
const STAMP_RE = / @ (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s*$/;

/** Split the " @ <ISO>" stamp off a line. */
export function splitStamp(line: string): { text: string; at: number | null } {
  const m = STAMP_RE.exec(line);
  if (!m?.[1]) return { text: line, at: null };
  return { text: line.slice(0, m.index), at: Date.parse(m[1]) };
}

/** Classify one worker log line (training runner steps, Python script output, pino JSON). */
export function classifyLine(line: string): LineKind {
  const s = line.trim();
  if (STEP_RE.test(s) || s.startsWith('== ')) return 'step';
  if (/^✖|Traceback|^\s*File "|Error\b|error:|\bfailed\b|Exception|exit code [1-9]/i.test(s)) {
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

export interface StepMark {
  index: number;
  total: number;
  label: string;
  at: number | null;
}

/** Every "▶ Step i/n: label" header in order (a re-run step keeps its latest header). */
export function stepMarks(lines: string[]): StepMark[] {
  const byIndex = new Map<number, StepMark>();
  for (const raw of lines) {
    const { text, at } = splitStamp(raw.trim());
    const m = STEP_RE.exec(text);
    if (m) byIndex.set(Number(m[1]), { index: Number(m[1]), total: Number(m[2]), label: m[3] ?? '', at });
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** Current step from "▶ Step i/n: label" lines (the last one wins). */
export function currentStep(lines: string[]): StepMark | null {
  const marks = stepMarks(lines);
  return marks[marks.length - 1] ?? null;
}

export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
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
  /** Job timestamps (ISO): fill in times the log itself doesn't carry (older logs). */
  createdAt?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  /** File name for "Download" (without extension). */
  fileName?: string;
  emptyText?: string;
}

type StepState = 'done' | 'running' | 'failed' | 'pending';

interface StepRow {
  index: number;
  label: string;
  state: StepState;
  start: number | null;
  end: number | null;
}

/** The full step list: steps seen in the log, plus the ones still to come (from "i/n"). */
function buildSteps(marks: StepMark[], state: TerminalState, endAt: number | null, now: number): StepRow[] {
  const total = Math.max(0, ...marks.map((m) => m.total));
  const last = marks[marks.length - 1];
  const rows: StepRow[] = [];
  for (let i = 1; i <= total; i += 1) {
    const mark = marks.find((m) => m.index === i);
    const next = marks.find((m) => m.index === i + 1);
    let st: StepState = 'pending';
    if (mark) {
      if (state === 'succeeded' || (last && i < last.index)) st = 'done';
      else if (state === 'running' || state === 'queued') st = 'running';
      else st = 'failed'; // failed / cancelled: it stopped in this step
    }
    const start = mark?.at ?? null;
    const end = next?.at ?? (mark && st !== 'running' ? endAt : st === 'running' ? now : null);
    rows.push({ index: i, label: mark?.label ?? 'Waiting', state: st, start, end });
  }
  return rows;
}

function StepIcon({ state, index }: { state: StepState; index: number }) {
  const base = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold';
  if (state === 'done') return <span className={`${base} bg-[#064e3b] text-[#6ee7b7]`}>✓</span>;
  if (state === 'failed') return <span className={`${base} bg-[#7f1d1d] text-[#fecaca]`}>✕</span>;
  if (state === 'running')
    return (
      <span className={`${base} relative text-[#67e8f9]`} aria-label="running">
        <span className="absolute inset-0 animate-spin rounded-full border-2 border-[#1e293b] border-t-[#22d3ee]" />
        {index}
      </span>
    );
  return <span className={`${base} border border-[#334155] text-[#64748b]`}>{index}</span>;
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

/** A terminal-style live log: step timeline with times, coloured lines, follow mode, copy, download. */
export function TerminalLog({
  text,
  title,
  state,
  createdAt,
  startedAt,
  finishedAt,
  fileName = 'job',
  emptyText = 'Waiting for the worker…',
}: Props) {
  const live = state === 'running' || state === 'queued';
  const now = useNow(live ? 1000 : 60_000);
  const lines = useMemo(() => text.replace(/\r/g, '').split('\n'), [text]);
  // Drop the blank lines the runner puts around step headers at the very start/end.
  const shown = useMemo(() => {
    const all = lines.map((l, i) => {
      const { text: t, at } = splitStamp(l);
      return { n: i + 1, text: t, at, kind: classifyLine(t) };
    });
    while (all.length && !all[0]?.text.trim()) all.shift();
    while (all.length && !all[all.length - 1]?.text.trim()) all.pop();
    return all;
  }, [lines]);
  const marks = useMemo(() => {
    const m = stepMarks(lines);
    // Logs from before step stamps: step 1 started when the job did.
    const first = m[0];
    if (first && first.at === null && startedAt) m[0] = { ...first, at: Date.parse(startedAt) };
    return m;
  }, [lines, startedAt]);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const errors = shown.filter((l) => l.kind === 'error').length;
  const visible = errorsOnly ? shown.filter((l) => l.kind === 'error' || l.kind === 'warn') : shown;
  const st = STATE_STYLE[state];

  // Times: from the log's stamps, else the job's own timestamps.
  const firstMark = marks[0];
  const endMark = [...shown].reverse().find((l) => l.at !== null && /^\s*[✔✖]/.test(l.text));
  const endAt = endMark?.at ?? (finishedAt ? Date.parse(finishedAt) : null);
  const beganAt = firstMark?.at ?? (startedAt ? Date.parse(startedAt) : null);
  const steps = buildSteps(marks, state, endAt, now);
  const active = steps.find((s) => s.state === 'running' || s.state === 'failed') ?? null;
  const done = steps.filter((s) => s.state === 'done').length;
  const progress = steps.length ? (state === 'succeeded' ? 1 : (done + (active ? 0.5 : 0)) / steps.length) : 0;

  let summary: React.ReactNode;
  if (state === 'queued') {
    summary = `Waiting for the training worker${createdAt ? ` since ${formatClock(Date.parse(createdAt))}` : ''}`;
  } else if (state === 'running') {
    summary = (
      <>
        Running{active ? ` step ${active.index} of ${steps.length}` : ''}
        {beganAt ? ` · started ${formatClock(beganAt)} · ${formatDuration(now - beganAt)} so far` : ''}
      </>
    );
  } else if (state === 'succeeded') {
    summary = `Finished${endAt ? ` at ${formatClock(endAt)}` : ''}${beganAt && endAt ? ` · took ${formatDuration(endAt - beganAt)}` : ''}`;
  } else {
    summary = (
      <>
        {state === 'cancelled' ? 'Cancelled' : 'Stopped'}
        {active ? ` at step ${active.index} of ${steps.length} (${active.label})` : ''}
        {endAt ? ` · ${formatClock(endAt)}` : ''}
        {beganAt && endAt ? ` · after ${formatDuration(endAt - beganAt)}` : ''}
      </>
    );
  }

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

      {/* Where the job is: summary, progress, and a timeline of its steps with times */}
      <div className="border-b border-[#1e293b] px-3 py-3" data-testid="job-timeline">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[11px]">
          <span
            className={
              state === 'failed' ? 'text-[#fca5a5]' : state === 'succeeded' ? 'text-[#86efac]' : 'text-[#e2e8f0]'
            }
          >
            {summary}
          </span>
          <span className="text-[#64748b]">
            {shown.length} lines{errors ? ` · ${errors} error${errors > 1 ? 's' : ''}` : ''}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-[#1e293b]">
          <div
            className={`relative h-full overflow-hidden rounded-full transition-[width] duration-300 ${
              state === 'failed' ? 'bg-[#f87171]' : 'bg-gradient-to-r from-[#6366f1] to-[#22d3ee]'
            }`}
            style={{ width: `${Math.max(live ? 6 : 0, progress * 100)}%` }}
          >
            {live && <span className="terminal-shimmer absolute inset-0" />}
          </div>
        </div>
        {steps.length > 0 && (
          <ol className="mt-3 flex flex-col gap-2">
            {steps.map((s) => (
              <li
                key={s.index}
                className={`flex items-center gap-3 font-mono text-xs ${s.state === 'pending' ? 'opacity-60' : ''}`}
              >
                <StepIcon state={s.state} index={s.index} />
                <span
                  className={`min-w-0 flex-1 truncate ${
                    s.state === 'failed'
                      ? 'text-[#fca5a5]'
                      : s.state === 'running'
                        ? 'text-[#67e8f9]'
                        : s.state === 'done'
                          ? 'text-[#e2e8f0]'
                          : 'text-[#64748b]'
                  }`}
                >
                  {s.label}
                </span>
                <span className="shrink-0 text-[#64748b]">
                  {s.start ? formatClock(s.start) : s.state === 'pending' ? 'not started' : ''}
                </span>
                <span
                  className={`w-16 shrink-0 text-right tabular-nums ${
                    s.state === 'failed' ? 'text-[#fca5a5]' : s.state === 'running' ? 'text-[#67e8f9]' : 'text-[#94a3b8]'
                  }`}
                >
                  {s.start && s.end ? formatDuration(s.end - s.start) : '—'}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>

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
                <span className="hidden w-[76px] shrink-0 select-none text-[#475569] sm:inline">
                  {l.at ? formatClock(l.at) : ''}
                </span>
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
