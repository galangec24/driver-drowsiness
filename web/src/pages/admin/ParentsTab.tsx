import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getParents, type ParentRow } from '../../api/admin';
import { errorMessage } from '../../api/client';
import { GlassCard } from '../../components/ui/GlassCard';
import { Icon } from '../../components/ui/Icon';
import { OrbitLoader } from '../../components/ui/OrbitLoader';
import { formatTime, initials, timeAgo } from '../../lib/format';
import { Badge } from './shared';
import { MonitorLinksCard } from '../../components/driver/MonitorLinksCard';
import { CreateParentCard } from './CreateParentCard';

const SIGN_IN: Record<ParentRow['signIn'], string> = {
  password: 'Password',
  google: 'Google',
  'google+password': 'Google + password',
};

type Filter = 'all' | 'online' | 'attention';
type Sort = 'newest' | 'alerts' | 'name';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'online', label: 'Online now' },
  { id: 'attention', label: 'Needs attention' },
];

/** Unverified e-mail, or created by an admin and never signed in: someone should follow up. */
const needsAttention = (p: ParentRow) => !p.emailVerified || Boolean(p.mustChangePassword);

function Initials({ name, size = 36, online }: { name: string; size?: number; online?: boolean }) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span className="flex h-full w-full items-center justify-center rounded-full border border-white/10 bg-gradient-to-br from-accent-primary/45 to-accent-glow/15 text-xs font-bold text-white">
        {initials(name)}
      </span>
      {online !== undefined && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-ink-900 ${online ? 'bg-accent-ok' : 'bg-white/30'}`}
          title={online ? 'Online' : 'Offline'}
        />
      )}
    </span>
  );
}

function StatTile({ label, value, hint, tone = 'plain' }: { label: string; value: number; hint: string; tone?: 'plain' | 'ok' | 'warn' }) {
  const accent = { plain: 'text-white', ok: 'text-accent-ok', warn: 'text-accent-warn' }[tone];
  return (
    <GlassCard interactive={false} className="flex flex-col gap-1">
      <p className="label">{label}</p>
      <p className={`text-3xl font-extrabold tabular-nums ${accent}`}>{value}</p>
      <p className="text-xs text-ink-muted">{hint}</p>
    </GlassCard>
  );
}

/** One line under the parent's name instead of a stack of badges. */
function StatusLine({ p }: { p: ParentRow }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      {p.role === 'admin' && <Badge tone="info">admin</Badge>}
      {!p.emailVerified && <Badge tone="warn">unverified</Badge>}
      {p.mustChangePassword && <Badge tone="warn">not signed in yet</Badge>}
      {p.createdByAdmin && <Badge>created by admin</Badge>}
    </div>
  );
}

function DriverCards({ p }: { p: ParentRow }) {
  // TESTING PHASE: the phone monitor link of one driver (MonitorLinksCard), opened from its card.
  const [monitorFor, setMonitorFor] = useState<string | null>(null);
  if (!p.drivers.length)
    return (
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Icon name="drivers" size={16} /> No drivers registered yet.
      </p>
    );
  const selected = p.drivers.find((d) => d.id === monitorFor);
  return (
    <div className="flex flex-col gap-3">
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {p.drivers.map((d) => (
          <li key={d.id} className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 p-3">
            <Initials name={d.name} size={34} online={d.online} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">{d.name}</p>
              <p className="truncate text-xs text-ink-muted">
                {d.relationship || 'Driver'} · {d.online ? 'Online' : 'Offline'}
                {!d.faceEnrolled && <span className="text-accent-warn"> · No face photo</span>}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMonitorFor((cur) => (cur === d.id ? null : d.id))}
              aria-expanded={monitorFor === d.id}
              className="shrink-0 rounded-lg border border-white/10 px-2.5 py-1 text-xs font-semibold text-accent-glow transition-colors hover:bg-white/10 active:translate-y-px"
            >
              Phone monitor
            </button>
          </li>
        ))}
      </ul>
      {selected && <MonitorLinksCard driverId={selected.id} driverName={selected.name} familyName={p.name} />}
    </div>
  );
}

function AlertsCell({ p }: { p: ParentRow }) {
  if (!p.alertsTotal) return <span className="text-ink-muted">None</span>;
  return (
    <span className="tabular-nums">
      <span className={p.alerts7d ? 'font-semibold text-white' : 'text-ink-muted'}>{p.alerts7d} this week</span>
      <span className="text-ink-muted"> · {p.alertsTotal} total</span>
    </span>
  );
}

/** Every account (parents and admins) with how many drivers each registered. */
export function ParentsTab() {
  const q = useQuery({ queryKey: ['admin', 'parents'], queryFn: getParents, refetchInterval: 15000 });
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('newest');
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    let list = q.data?.parents ?? [];
    if (s)
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(s) ||
          p.email.toLowerCase().includes(s) ||
          p.drivers.some((d) => d.name.toLowerCase().includes(s)),
      );
    if (filter === 'online') list = list.filter((p) => p.onlineDrivers > 0);
    if (filter === 'attention') list = list.filter(needsAttention);
    const by: Record<Sort, (a: ParentRow, b: ParentRow) => number> = {
      newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
      alerts: (a, b) => b.alerts7d - a.alerts7d || b.alertsTotal - a.alertsTotal,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    return [...list].sort(by[sort]);
  }, [q.data, search, filter, sort]);

  if (q.isLoading)
    return (
      <div className="flex justify-center py-16">
        <OrbitLoader size={72} />
      </div>
    );
  if (q.isError || !q.data)
    return (
      <GlassCard interactive={false} className="text-red-200">
        {errorMessage(q.error)}
      </GlassCard>
    );
  const t = q.data.totals;
  const attention = q.data.parents.filter(needsAttention).length;
  const filtered = search.trim() !== '' || filter !== 'all';
  const clear = () => {
    setSearch('');
    setFilter('all');
  };

  return (
    <div className="flex flex-col gap-6" data-testid="admin-parents">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Families" value={t.parents} hint={`${t.accounts} accounts incl. admins`} />
        <StatTile
          label="Drivers"
          value={t.drivers}
          hint={t.parents ? `${(t.drivers / Math.max(1, t.parents)).toFixed(1)} per family on average` : 'None yet'}
        />
        <StatTile
          label="Online now"
          value={t.onlineDrivers}
          hint={`of ${t.drivers} driver${t.drivers === 1 ? '' : 's'}`}
          tone={t.onlineDrivers ? 'ok' : 'plain'}
        />
        <StatTile
          label="Need attention"
          value={attention}
          hint={attention ? 'Unverified or not signed in yet' : 'Everyone is set up'}
          tone={attention ? 'warn' : 'plain'}
        />
      </div>

      <CreateParentCard />

      {/* Toolbar: search, quick filters, sort */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <label className="glass-inset flex h-11 flex-1 items-center gap-2.5 px-3.5 focus-within:border-accent-glow/60">
          <Icon name="search" size={18} className="text-ink-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by parent, e-mail or driver"
            aria-label="Search parents"
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-ink-muted"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="rounded-md p-1 text-ink-muted hover:bg-white/10 hover:text-white"
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <div className="glass-inset flex p-1" role="group" aria-label="Filter parents">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  filter === f.id ? 'bg-accent-primary/40 text-white shadow-glow' : 'text-ink-muted hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            aria-label="Sort parents"
            className="glass-inset h-11 cursor-pointer px-3 text-sm text-white outline-none"
          >
            <option value="newest">Newest first</option>
            <option value="alerts">Most alerts this week</option>
            <option value="name">Name A–Z</option>
          </select>
        </div>
      </div>
      <p className="-mt-3 text-xs text-ink-muted">
        Showing {rows.length} of {q.data.parents.length}
        {filtered && (
          <>
            {' · '}
            <button type="button" onClick={clear} className="font-semibold text-accent-glow hover:underline">
              Clear filters
            </button>
          </>
        )}
      </p>

      {!rows.length ? (
        <GlassCard interactive={false} className="flex flex-col items-center gap-2 py-10 text-center">
          <Icon name="search" size={28} className="text-ink-muted" />
          <p className="font-semibold text-white">No matching families</p>
          <p className="text-sm text-ink-muted">Try another name or e-mail, or clear the filters.</p>
          {filtered && (
            <button type="button" onClick={clear} className="mt-1 text-sm font-semibold text-accent-glow hover:underline">
              Clear filters
            </button>
          )}
        </GlassCard>
      ) : (
        <>
          {/* Phones: one card per family. */}
          <div className="flex flex-col gap-3 md:hidden">
            {rows.map((p) => (
              <GlassCard key={p.id} interactive={false} className="flex flex-col gap-3">
                <div className="flex items-start gap-3">
                  <Initials name={p.name} size={40} online={p.onlineDrivers > 0} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-white">{p.name}</p>
                    <p className="truncate text-sm text-ink-muted">{p.email}</p>
                    <StatusLine p={p} />
                  </div>
                </div>
                <dl className="grid grid-cols-3 gap-2 rounded-xl bg-black/15 p-3 text-center">
                  <div>
                    <dt className="text-[11px] text-ink-muted">Drivers</dt>
                    <dd className="text-lg font-bold text-white">{p.driverCount}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-ink-muted">Online</dt>
                    <dd className={`text-lg font-bold ${p.onlineDrivers ? 'text-accent-ok' : 'text-white'}`}>
                      {p.onlineDrivers}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-ink-muted">Alerts · 7d</dt>
                    <dd className="text-lg font-bold text-white">{p.alerts7d}</dd>
                  </div>
                </dl>
                <DriverCards p={p} />
                <p className="text-xs text-ink-muted">
                  {SIGN_IN[p.signIn]} · joined {formatTime(p.createdAt)}
                </p>
              </GlassCard>
            ))}
          </div>

          {/* Tablets and up: a table; click a row for its drivers. */}
          <GlassCard interactive={false} padded={false} className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="px-4 py-3 font-semibold">Family</th>
                  <th className="px-4 py-3 font-semibold">Sign-in</th>
                  <th className="px-4 py-3 text-center font-semibold">Drivers</th>
                  <th className="px-4 py-3 font-semibold">Alerts</th>
                  <th className="px-4 py-3 font-semibold">Last alert</th>
                  <th className="px-4 py-3 font-semibold">Joined</th>
                  <th className="w-10 px-2 py-3" aria-label="Expand" />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const isOpen = open === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr
                        onClick={() => setOpen(isOpen ? null : p.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setOpen(isOpen ? null : p.id);
                          }
                        }}
                        tabIndex={0}
                        aria-expanded={isOpen}
                        className={`cursor-pointer border-b border-white/5 outline-none transition-colors hover:bg-white/5 focus-visible:bg-white/5 ${isOpen ? 'bg-white/5' : ''}`}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <Initials name={p.name} online={p.onlineDrivers > 0} />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-white">{p.name}</p>
                              <p className="truncate text-xs text-ink-muted">{p.email}</p>
                              <StatusLine p={p} />
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-ink-muted">{SIGN_IN[p.signIn]}</td>
                        <td className="px-4 py-3 text-center">
                          <span className="text-base font-bold tabular-nums text-white">{p.driverCount}</span>
                          {p.onlineDrivers > 0 && (
                            <p className="text-[11px] font-semibold text-accent-ok">{p.onlineDrivers} online</p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <AlertsCell p={p} />
                        </td>
                        <td className="px-4 py-3 text-ink-muted" title={p.lastAlertAt ? formatTime(p.lastAlertAt) : undefined}>
                          {p.lastAlertAt ? timeAgo(p.lastAlertAt) : '—'}
                        </td>
                        <td className="px-4 py-3 text-ink-muted">{formatTime(p.createdAt)}</td>
                        <td className="px-2 py-3 text-ink-muted">
                          <Icon
                            name="chevron"
                            size={20}
                            className={`transition-transform duration-200 ${isOpen ? 'rotate-180 text-white' : ''}`}
                          />
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-white/5 bg-black/15">
                          <td colSpan={7} className="px-4 py-4">
                            <DriverCards p={p} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </GlassCard>
        </>
      )}
    </div>
  );
}
