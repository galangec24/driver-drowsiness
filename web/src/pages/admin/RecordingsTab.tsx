import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteDemoSession,
  getDemoFile,
  getModel,
  listDemoSessions,
  listModels,
  type DemoSession,
  type DemoStep,
} from '../../api/admin';
import { errorMessage } from '../../api/client';
import { GlassCard } from '../../components/ui/GlassCard';
import { DepthButton } from '../../components/ui/DepthButton';
import { Icon } from '../../components/ui/Icon';
import { OrbitLoader } from '../../components/ui/OrbitLoader';
import { useToast } from '../../components/ui/Toast';
import { formatTime } from '../../lib/format';
import { Section } from './shared';

/** 0:38 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The step playing at `t` seconds (the gap before a step belongs to it: the "get ready" part). */
export function stepAt(steps: DemoStep[], t: number): DemoStep | null {
  let current: DemoStep | null = null;
  for (const s of steps) {
    if (t >= s.start - 4 && t < s.end + 0.01) return s;
    if (t >= s.end) current = s;
  }
  return current;
}

const pctText = (v: unknown) => (typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : '—');

/** Blob URL of a demo file, loaded with the admin's token; progress 0..1 while loading. */
function useDemoFile(id: string | null) {
  const [url, setUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    let made: string | null = null;
    setUrl(null);
    setProgress(0);
    setError(null);
    getDemoFile(id, (p) => live && setProgress(p))
      .then((blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch((err) => live && setError(errorMessage(err)));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id]);
  return { url, progress, error };
}

/** Before / after numbers of the latest eye model trained on the guided recordings. */
function Results({ sessions }: { sessions: DemoSession[] }) {
  const models = useQuery({ queryKey: ['admin', 'models'], queryFn: listModels });
  const latest = (models.data ?? [])
    .filter((m) => m.kind === 'eye_state')
    .find((m) => JSON.stringify(m.summary).includes('guided') || m.status === 'candidate');
  const detail = useQuery({
    queryKey: ['admin', 'model', latest?.id],
    queryFn: () => getModel(latest!.id),
    enabled: Boolean(latest),
  });
  const rows = (detail.data?.metrics?.test_by_dataset ?? []) as {
    dataset: string;
    candidate?: { accuracy?: number };
    live?: { accuracy?: number };
  }[];
  const guided = rows.find((r) => r.dataset.includes('eyes_guided'));
  const open = sessions.reduce((n, s) => n + s.steps.reduce((m, x) => m + x.open, 0), 0);
  const closed = sessions.reduce((n, s) => n + s.steps.reduce((m, x) => m + x.closed, 0), 0);

  const tiles: { label: string; before: string; after: string; hint: string }[] = [
    {
      label: 'Look-alike frames',
      before: pctText(guided?.live?.accuracy),
      after: pctText(guided?.candidate?.accuracy),
      hint: 'one eye shut, irritated, squinting: held-out frames',
    },
    {
      label: 'Real in-car video (DMD)',
      before: pctText(latest?.summary.inCarLiveAccuracy),
      after: pctText(latest?.summary.inCarAccuracy),
      hint: 'other drivers, real cars: never seen in training',
    },
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {tiles.map((t) => (
        <GlassCard key={t.label} interactive={false} className="flex flex-col gap-1">
          <p className="label">{t.label}</p>
          <p className="flex items-baseline gap-2 tabular-nums">
            <span className="text-lg font-semibold text-ink-muted line-through decoration-1">{t.before}</span>
            <span aria-hidden className="text-ink-muted">→</span>
            <span className="text-3xl font-extrabold text-accent-ok">{t.after}</span>
          </p>
          <p className="text-xs text-ink-muted">Old model → new model · {t.hint}</p>
        </GlassCard>
      ))}
      <GlassCard interactive={false} className="flex flex-col gap-1">
        <p className="label">Eye crops learned</p>
        <p className="text-3xl font-extrabold tabular-nums text-white">{(open + closed).toLocaleString()}</p>
        <p className="text-xs text-ink-muted">
          {open.toLocaleString()} open · {closed.toLocaleString()} closed, from {sessions.length} session
          {sessions.length === 1 ? '' : 's'}
        </p>
      </GlassCard>
    </div>
  );
}

function CropSheet({ step }: { step: DemoStep }) {
  const sheet = useDemoFile(step.sheetFileId);
  return (
    <GlassCard interactive={false} className="flex flex-col gap-3">
      <div>
        <p className="font-semibold text-white">What the model saw · {step.title}</p>
        <p className="text-sm text-ink-muted">
          {step.sheetFileId
            ? `A sample of the ${step.open + step.closed} eye crops from this step and the label each was given.`
            : 'No eye crops from this step: a hand over the eye is not an eye. It still trains the false-alarm checker.'}
        </p>
      </div>
      {step.sheetFileId &&
        (sheet.url ? (
          <img
            src={sheet.url}
            alt={`Eye crops labelled Open and Closed from ${step.title}`}
            className="w-full max-w-xl rounded-lg border border-white/10 [image-rendering:pixelated]"
          />
        ) : (
          <div className="h-24 max-w-xl animate-pulse rounded-lg bg-white/5" />
        ))}
    </GlassCard>
  );
}

function Player({ session }: { session: DemoSession }) {
  const video = useDemoFile(session.videoFileId);
  const ref = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const steps = session.steps;
  const current = stepAt(steps, t) ?? steps[0] ?? null;
  const index = current ? steps.indexOf(current) : -1;
  const preparing = current ? t < current.start : false;

  const seek = (s: DemoStep) => {
    const v = ref.current;
    if (!v) return;
    v.currentTime = s.start;
    void v.play().catch(() => {});
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* Video with the step caption drawn over it */}
        <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-black shadow-depth-2">
          {video.url ? (
            <video
              ref={ref}
              src={video.url}
              controls
              playsInline
              onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
              onSeeked={(e) => setT(e.currentTarget.currentTime)}
              className="aspect-[4/3] w-full bg-black"
              data-testid="demo-video"
            />
          ) : (
            <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-3 px-6 text-center">
              {video.error ? (
                <p className="text-sm text-red-200">{video.error}</p>
              ) : (
                <>
                  <OrbitLoader size={56} />
                  <p className="text-sm text-white/80">
                    Loading video {Math.round(video.progress * 100)}% · {(session.videoBytes / 1e6).toFixed(1)} MB
                  </p>
                  <div className="h-1.5 w-56 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-accent-primary transition-[width] duration-200"
                      style={{ width: `${Math.max(4, video.progress * 100)}%` }}
                    />
                  </div>
                </>
              )}
            </div>
          )}
          {video.url && current && (
            <div
              className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/80 via-black/40 to-transparent p-4"
              data-testid="demo-caption"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-white/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#ffffff]">
                  Step {index + 1}/{steps.length}
                </span>
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                    current.video === 'drowsy' ? 'bg-[#dc2626] text-[#ffffff]' : 'bg-[#059669] text-[#ffffff]'
                  }`}
                >
                  {current.video === 'drowsy' ? 'Drowsy: must alert' : 'Not drowsy: must stay quiet'}
                </span>
                {preparing && <span className="text-[11px] text-[#cbd5e1]">getting ready…</span>}
              </div>
              <p className="mt-1.5 text-base font-bold text-[#ffffff] drop-shadow sm:text-lg">{current.title}</p>
              <p className="max-w-2xl text-xs text-[#e2e8f0] drop-shadow sm:text-sm">{current.teaches}</p>
            </div>
          )}
        </div>

        {/* Chapters */}
        <GlassCard interactive={false} padded={false} className="flex max-h-[34rem] flex-col overflow-hidden">
          <div className="border-b border-white/10 px-4 py-3">
            <p className="font-semibold text-white">Steps</p>
            <p className="text-xs text-ink-muted">Click a step to jump to it.</p>
          </div>
          <ol className="flex-1 overflow-y-auto p-2">
            {steps.map((s, i) => {
              const active = s === current;
              return (
                <li key={s.key}>
                  <button
                    type="button"
                    onClick={() => seek(s)}
                    disabled={!video.url}
                    aria-current={active ? 'step' : undefined}
                    className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors disabled:cursor-wait ${
                      active ? 'bg-accent-primary/25' : 'hover:bg-white/5'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                        s.video === 'drowsy' ? 'bg-accent-danger/25 text-red-200' : 'bg-accent-ok/20 text-emerald-200'
                      }`}
                    >
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-sm font-semibold ${active ? 'text-white' : 'text-white/90'}`}>
                        {s.title}
                      </span>
                      <span className="block text-xs text-ink-muted">
                        {clock(s.start)}–{clock(s.end)} ·{' '}
                        {s.open + s.closed ? `${s.open} open · ${s.closed} closed` : 'no eye crops'}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </GlassCard>
      </div>
      {current && <CropSheet step={current} />}
    </div>
  );
}

/** Admin > Recordings: the guided training sessions, for presentations (the defense). */
export function RecordingsTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin', 'demo'], queryFn: listDemoSessions });
  const [selected, setSelected] = useState<string | null>(null);
  const sessions = useMemo(() => q.data ?? [], [q.data]);
  const session = sessions.find((s) => s.id === selected) ?? sessions[0] ?? null;
  const remove = useMutation({
    mutationFn: deleteDemoSession,
    onSuccess: () => {
      setSelected(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'demo'] });
      toast.show({ title: 'Recording removed', tone: 'success' });
    },
    onError: (err) => toast.show({ title: 'Could not remove', body: errorMessage(err), tone: 'danger' }),
  });

  if (q.isLoading)
    return (
      <div className="flex justify-center py-16">
        <OrbitLoader size={72} />
      </div>
    );
  if (q.isError)
    return (
      <GlassCard interactive={false} className="text-red-200">
        {errorMessage(q.error)}
      </GlassCard>
    );

  return (
    <div className="flex flex-col gap-8" data-testid="admin-recordings">
      <Section
        title="What the eye model was taught"
        subtitle="Guided webcam sessions: the look-alikes of drowsiness (one eye shut, irritated eyes, squinting) and real closures. Admin-only: they show a driver's face."
      >
        {sessions.length ? (
          <Results sessions={sessions} />
        ) : (
          <GlassCard interactive={false} className="flex flex-col gap-2">
            <p className="font-semibold text-white">No recordings published yet</p>
            <p className="text-sm text-ink-muted">On the training computer, after a guided recording:</p>
            <pre className="overflow-x-auto rounded-lg bg-black/30 p-3 font-mono text-xs text-white/90">
              {'cd ml && python scripts/make_demo.py\ncd ../backend && npm run demo:publish'}
            </pre>
          </GlassCard>
        )}
      </Section>

      {session && (
        <Section
          title="Watch a session"
          subtitle="The captions follow the video: what each step is and what it teaches the model."
          action={
            <DepthButton
              size="sm"
              variant="danger"
              loading={remove.isPending}
              icon={<Icon name="trash" size={16} />}
              onClick={() => {
                if (window.confirm('Remove this recording from the website? The files on the training computer stay.'))
                  remove.mutate(session.id);
              }}
            >
              Remove
            </DepthButton>
          }
        >
          {sessions.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Sessions">
              {sessions.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={s.id === session.id}
                  onClick={() => setSelected(s.id)}
                  className={`rounded-xl border px-3 py-2 text-left text-sm transition-colors ${
                    s.id === session.id
                      ? 'border-accent-glow/60 bg-accent-primary/25 text-white'
                      : 'border-white/10 text-ink-muted hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <span className="block font-semibold">Session {sessions.length - i}</span>
                  <span className="block text-xs">
                    {s.recorded ? formatTime(s.recorded) : s.session} · {clock(s.duration)}
                  </span>
                </button>
              ))}
            </div>
          )}
          <Player key={session.id} session={session} />
        </Section>
      )}
    </div>
  );
}
