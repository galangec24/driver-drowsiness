import { Fragment, useEffect, useRef, type KeyboardEvent } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { useAuth } from '../../store/auth';
import { useRealtime } from '../../hooks/useRealtime';
import type { TrainingJob } from '../../api/admin';
import { Icon } from '../../components/ui/Icon';
import { OverviewTab } from './OverviewTab';
import { ParentsTab } from './ParentsTab';
import { DatasetsTab } from './DatasetsTab';
import { TrainingTab } from './TrainingTab';
import { ModelsTab } from './ModelsTab';
import { FeedbackTab } from './FeedbackTab';
import { SurveysTab } from './SurveysTab';
import { RatingsTab } from './RatingsTab';
import { RecordingsTab } from './RecordingsTab';

// Two groups: people (accounts and what they tell us) | models (data → training → release).
const TABS = [
  { id: 'overview', label: 'Overview', icon: 'dashboard', group: 'people' },
  { id: 'parents', label: 'Parents', icon: 'drivers', group: 'people' },
  { id: 'feedback', label: 'Feedback', icon: 'mail', group: 'people' },
  { id: 'surveys', label: 'Surveys', icon: 'poll', group: 'people' },
  { id: 'ratings', label: 'Ratings', icon: 'heart', group: 'people' },
  { id: 'datasets', label: 'Datasets', icon: 'download', group: 'models' },
  { id: 'recordings', label: 'Recordings', icon: 'camera', group: 'models' },
  { id: 'training', label: 'Training', icon: 'lab', group: 'models' },
  { id: 'models', label: 'Models', icon: 'shield', group: 'models' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** Live job status + log lines from the training worker (admins' socket room). */
function useTrainingEvents() {
  const { socket } = useRealtime();
  const qc = useQueryClient();
  useEffect(() => {
    if (!socket) return undefined;
    const onJob = (job: TrainingJob) => {
      qc.setQueryData<TrainingJob>(['admin', 'job', job.id], (old) => ({ ...old, ...job, log: old?.log ?? '' }));
      void qc.invalidateQueries({ queryKey: ['admin', 'jobs'] });
      if (job.status === 'succeeded') {
        void qc.invalidateQueries({ queryKey: ['admin', 'models'] });
        void qc.invalidateQueries({ queryKey: ['admin', 'datasets'] });
        void qc.invalidateQueries({ queryKey: ['admin', 'overview'] });
      }
    };
    const onLog = ({ jobId, text }: { jobId: string; text: string }) => {
      qc.setQueryData<TrainingJob>(['admin', 'job', jobId], (old) =>
        old ? { ...old, log: ((old.log ?? '') + text).slice(-60000) } : old,
      );
    };
    // New feedback from users / replies from another admin: refresh the inbox.
    const onFeedback = () => void qc.invalidateQueries({ queryKey: ['admin', 'feedback'] });
    socket.on('feedback:new', onFeedback);
    socket.on('feedback:updated', onFeedback);
    socket.on('training:job', onJob);
    socket.on('training:log', onLog);
    return () => {
      socket.off('feedback:new', onFeedback);
      socket.off('feedback:updated', onFeedback);
      socket.off('training:job', onJob);
      socket.off('training:log', onLog);
    };
  }, [socket, qc]);
}

export function AdminPage() {
  const { user } = useAuth();
  const { tab: pathTab } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // /admin/<tab>; the older /admin?tab=<tab> links still work.
  const tab = (TABS.find((t) => t.id === (pathTab ?? params.get('tab')))?.id ?? 'overview') as TabId;
  const go = (id: TabId) => navigate(id === 'overview' ? '/admin' : `/admin/${id}`);
  useTrainingEvents();
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
  // Keep the selected tab in view when the bar scrolls (phones).
  useEffect(() => {
    tabRefs.current[tab]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [tab]);
  // Arrow keys / Home / End move between tabs (WAI-ARIA tabs pattern).
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const id = TABS[(next + TABS.length) % TABS.length]?.id;
    if (!id) return;
    go(id);
    tabRefs.current[id]?.focus();
  };

  if (user?.role !== 'admin') return <Navigate to="/" replace />;

  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="page-title">{tab === 'parents' ? 'Admin · parents' : 'Admin console'}</h1>
        <p className="text-sm text-ink-muted">
          {tab === 'parents'
            ? 'Every account and the drivers registered to it. Click a row to see the drivers.'
            : 'Accounts across the system, and the models every driver and in-car device uses: collect data, train, review and promote.'}
        </p>
      </header>

      {/* Sizes to its tabs; on a narrow screen it swipes sideways (no visible scrollbar). */}
      <div
        className="glass-inset no-scrollbar flex w-full max-w-full items-center gap-0.5 overflow-x-auto p-1 sm:w-fit"
        role="tablist"
        aria-label="Admin sections"
        onKeyDown={onTabKey}
      >
        {TABS.map((t, i) => (
          <Fragment key={t.id}>
            {i > 0 && TABS[i - 1]?.group !== t.group && (
              <span aria-hidden className="mx-1.5 h-6 w-px shrink-0 bg-white/15" />
            )}
            <button
              ref={(el) => {
                tabRefs.current[t.id] = el;
              }}
              role="tab"
              type="button"
              id={`admin-tab-${t.id}`}
              aria-selected={tab === t.id}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => go(t.id)}
              className={`relative flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 text-sm font-semibold transition-colors active:translate-y-px ${tab === t.id ? 'text-white' : 'text-ink-muted hover:bg-white/5 hover:text-white'}`}
            >
              {tab === t.id && (
                <motion.span
                  layoutId="admin-tab"
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                  className="absolute inset-0 rounded-lg bg-accent-primary/40 shadow-glow"
                />
              )}
              <Icon name={t.icon} size={16} className="relative opacity-80" />
              <span className="relative">{t.label}</span>
            </button>
          </Fragment>
        ))}
      </div>

      {tab === 'overview' && <OverviewTab onNavigate={go} />}
      {tab === 'parents' && <ParentsTab />}
      {tab === 'feedback' && <FeedbackTab />}
      {tab === 'surveys' && <SurveysTab />}
      {tab === 'ratings' && <RatingsTab />}
      {tab === 'datasets' && <DatasetsTab />}
      {tab === 'recordings' && <RecordingsTab />}
      {tab === 'training' && <TrainingTab />}
      {tab === 'models' && <ModelsTab />}
    </div>
  );
}
