import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { listAlerts, markAlertRead, type AlertFilters, type AlertStatus } from '../api/alerts';
import { listDrivers } from '../api/drivers';
import { errorMessage } from '../api/client';
import type { Alert, AlertType } from '../api/types';
import { AlertDetailModal } from '../components/alert/AlertDetailModal';
import { usePollingFallback } from '../hooks/useRealtime';
import { AlertFeed } from '../components/alert/AlertFeed';
import { GlassCard } from '../components/ui/GlassCard';
import { OrbitLoader } from '../components/ui/OrbitLoader';
import { ALERT_LABEL } from '../lib/format';
import { DepthButton } from '../components/ui/DepthButton';
import { Icon } from '../components/ui/Icon';
import { useRemoveAlerts } from '../hooks/useAcknowledge';

type StatusFilter = 'all' | AlertStatus;
type RangeFilter = 'all' | '1h' | '24h' | '7d';

const RANGE_MS: Record<Exclude<RangeFilter, 'all'>, number> = {
  '1h': 3600e3,
  '24h': 24 * 3600e3,
  '7d': 7 * 24 * 3600e3,
};

const selectClass =
  'h-11 rounded-xl border border-white/10 bg-black/25 px-3 text-sm text-white shadow-inner outline-none focus:border-accent-glow/70';

export function AlertsPage() {
  const refetchInterval = usePollingFallback();
  const [driverId, setDriverId] = useState('');
  const [type, setType] = useState<AlertType | ''>('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [range, setRange] = useState<RangeFilter>('all');
  // Recompute "from" only when the range selection changes so the query key is stable.
  const from = useMemo(
    () => (range === 'all' ? undefined : new Date(Date.now() - RANGE_MS[range]).toISOString()),
    [range],
  );

  const filters: AlertFilters = {
    limit: 50,
    ...(driverId && { driverId }),
    ...(type && { type }),
    ...(status !== 'all' && { status }),
    ...(from && { from }),
  };

  const drivers = useQuery({ queryKey: ['drivers'], queryFn: listDrivers });
  const alerts = useQuery({ queryKey: ['alerts', filters], queryFn: () => listAlerts(filters), refetchInterval });
  const remove = useRemoveAlerts();

  // ?open=<id>: a clicked notification. Mark it read and show its details.
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const [opened, setOpened] = useState<Alert | null>(null);
  const [openError, setOpenError] = useState('');
  useEffect(() => {
    if (!openId) return undefined;
    let cancelled = false;
    setOpenError('');
    markAlertRead({ id: openId, read: true })
      .then((a) => !cancelled && setOpened(a))
      .catch((err) => !cancelled && setOpenError(errorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [openId]);
  const closeOpened = () => {
    setOpened(null);
    params.delete('open');
    setParams(params, { replace: true });
  };
  const expiredCount = alerts.data?.expired ?? 0;

  return (
    <div className="flex flex-col gap-6">
      {opened && <AlertDetailModal alert={opened} onClose={closeOpened} />}
      <header>
        <h1 className="page-title">Alerts</h1>
        {openError && (
          <p role="alert" className="mt-1 text-sm text-amber-300">
            Could not open that alert: {openError}
          </p>
        )}
        <p className="text-sm text-ink-muted">
          {alerts.data ? `${alerts.data.unacknowledged} to acknowledge today.` : 'Chronological feed.'} Acknowledging
          here clears it on every device. Alerts can only be acknowledged on the day they happen; after that they are
          kept as unacknowledged and can be removed.
        </p>
        <p className="mt-1 text-xs text-ink-muted" data-testid="alert-retention">
          Alerts are kept for today and yesterday, then deleted automatically with their photos.
        </p>
        {expiredCount > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-ink-muted">{expiredCount} unacknowledged from previous days</span>
            <DepthButton
              size="sm"
              variant="secondary"
              icon={<Icon name="trash" size={16} />}
              loading={remove.isPending}
              onClick={() => {
                if (window.confirm(`Remove all ${expiredCount} unacknowledged alerts from previous days?`)) {
                  remove.mutate({ expired: true });
                }
              }}
              data-testid="remove-expired"
            >
              Remove them
            </DepthButton>
          </div>
        )}
      </header>

      <GlassCard interactive={false} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <label className="flex flex-col gap-1">
          <span className="label">Driver</span>
          <select
            className={selectClass}
            value={driverId}
            onChange={(e) => setDriverId(e.target.value)}
            aria-label="Filter by driver"
          >
            <option value="" className="bg-ink-900">
              All drivers
            </option>
            {drivers.data?.map((d) => (
              <option key={d.id} value={d.id} className="bg-ink-900">
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Type</span>
          <select
            className={selectClass}
            value={type}
            onChange={(e) => setType(e.target.value as AlertType | '')}
            aria-label="Filter by type"
          >
            <option value="" className="bg-ink-900">
              All types
            </option>
            {(Object.keys(ALERT_LABEL) as AlertType[]).map((t) => (
              <option key={t} value={t} className="bg-ink-900">
                {ALERT_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Status</span>
          <select
            className={selectClass}
            value={status}
            onChange={(e) => setStatus(e.target.value as StatusFilter)}
            aria-label="Filter by status"
          >
            <option value="all" className="bg-ink-900">
              All
            </option>
            <option value="open" className="bg-ink-900">
              To acknowledge (today)
            </option>
            <option value="acknowledged" className="bg-ink-900">
              Acknowledged
            </option>
            <option value="expired" className="bg-ink-900">
              Unacknowledged (previous days)
            </option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Time</span>
          <select
            className={selectClass}
            value={range}
            onChange={(e) => setRange(e.target.value as RangeFilter)}
            aria-label="Filter by time"
          >
            <option value="all" className="bg-ink-900">
              Any time
            </option>
            <option value="1h" className="bg-ink-900">
              Last hour
            </option>
            <option value="24h" className="bg-ink-900">
              Last 24 hours
            </option>
            <option value="7d" className="bg-ink-900">
              Last 7 days
            </option>
          </select>
        </label>
      </GlassCard>

      {alerts.isLoading ? (
        <div className="flex justify-center py-16">
          <OrbitLoader size={72} />
        </div>
      ) : alerts.isError ? (
        <GlassCard interactive={false} className="text-red-200">
          {errorMessage(alerts.error)}
        </GlassCard>
      ) : (
        <AlertFeed alerts={alerts.data?.alerts ?? []} emptyText="No alerts match these filters." />
      )}
    </div>
  );
}
