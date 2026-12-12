import { api } from './client';

export type JobType =
  | 'fetch_dataset'
  | 'process_dmd'
  | 'train_verifier'
  | 'train_eye_state'
  | 'calibrate_yawn'
  | 'process_videos'
  | 'import_uploads';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type ModelKind = 'fp_verifier' | 'eye_state' | 'yawn_threshold';

export interface TrainingJob {
  id: string;
  type: JobType;
  params: Record<string, unknown>;
  status: JobStatus;
  error: string | null;
  releaseId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Machine that ran it (e.g. the laptop running `npm run worker`). */
  worker?: string | null;
  log?: string;
}

export interface ModelRelease {
  id: string;
  kind: ModelKind;
  status: 'candidate' | 'active' | 'retired';
  jobId: string | null;
  summary: Record<string, unknown>;
  createdAt: string;
  promotedAt: string | null;
  report?: string;
  metrics?: Record<string, unknown>;
}

export interface WorkerInfo {
  enabled: boolean;
  mlPython: string | null;
  monitorPython: string | null;
  mlDir: string;
  videosDir: string;
  problems: string[];
  /** local: this server trains; remote: a laptop worker is online; none: nobody can train. */
  mode?: 'local' | 'remote' | 'none';
  host?: string | null;
  lastSeen?: string;
}

export interface ParentDriver {
  id: string;
  name: string;
  relationship: string;
  faceEnrolled: boolean;
  online: boolean;
  createdAt: string;
}

export interface ParentRow {
  id: string;
  name: string;
  email: string;
  role: string;
  emailVerified: boolean;
  /** Created in the admin console (TESTING PHASE: gets the phone driver monitor). */
  createdByAdmin?: boolean;
  /** Still on the temporary password (has not signed in yet). */
  mustChangePassword?: boolean;
  signIn: 'password' | 'google' | 'google+password';
  createdAt: string;
  drivers: ParentDriver[];
  driverCount: number;
  onlineDrivers: number;
  alertsTotal: number;
  alerts7d: number;
  lastAlertAt: string | null;
}

export interface ParentsResponse {
  parents: ParentRow[];
  totals: { accounts: number; parents: number; unverified: number; drivers: number; onlineDrivers: number };
}

export async function getParents(): Promise<ParentsResponse> {
  return (await api.get<ParentsResponse>('/admin/parents')).data;
}

/** Create a parent account; the temporary password is e-mailed and returned once (shown to the admin). */
export async function createParent(body: {
  name: string;
  email: string;
  phone?: string;
}): Promise<{ temporaryPassword: string; emailSent: boolean; user: { id: string; email: string; name: string } }> {
  return (await api.post('/admin/parents', body)).data;
}

export interface CatalogDataset {
  id: string;
  title: string;
  /** local: made on this computer (guided webcam recordings), nothing to download. */
  source: 'kaggle' | 'manual' | 'local';
  slug?: string;
  url?: string;
  sizeMb?: number;
  task: 'eye_state' | 'yawn_calibration' | 'video' | 'reference';
  preset?: 'rldd' | 'folders';
  /** Manual eye dataset: the job that turns its videos into eye crops. */
  process?: 'dmd';
  description: string;
  local: {
    ready?: boolean;
    images?: number;
    open?: number;
    closed?: number;
    /** Manual eye dataset: archives / face videos placed in `folder`, and people in the processed set. */
    archives?: number;
    people?: number;
    lastCalibrated?: string | null;
    folder?: string;
    videos?: number;
    processed?: boolean;
  };
}

export interface DatasetsResponse {
  catalog: CatalogDataset[];
  synthetic: { main: Record<string, unknown> | null; shift: Record<string, unknown> | null };
  recordings: { name: string; drivers: number | null; rows?: number; sessions?: number }[];
  uploads: number;
  feedback: { labelled: number; falseAlarms: number; realAlarms: number; withWindow: number };
  videosDir: string;
}

export interface Overview {
  counts: { parents: number; drivers: number; alerts7d: number; alertsByType: Record<string, number> };
  feedback: { labelled: number; falseAlarms: number; falseAlarmRate: number | null };
  models: Record<ModelKind, (ModelRelease & { bundled?: undefined }) | { bundled: true; [k: string]: unknown }>;
  worker: WorkerInfo;
  lastJob: TrainingJob | null;
}

export async function getOverview(): Promise<Overview> {
  return (await api.get<Overview>('/admin/overview')).data;
}

/** One day from the database views alert_daily_summary + driver_daily_activity. */
export interface DailyReportRow {
  day: string;
  alerts: number;
  byType: Record<string, number>;
  falseAlarms: number;
  confirmed: number;
  drivers: number;
  minutesMonitored: number;
  drowsyMinutes: number;
  warningMinutes: number;
}

export interface DailyReport {
  since: string;
  timezone: string;
  rows: DailyReportRow[];
  summarisedUntil: string | null;
}

export async function getDailyReport(days = 14): Promise<DailyReport> {
  return (await api.get<DailyReport>('/admin/reports/daily', { params: { days } })).data;
}

export async function getDatasets(): Promise<DatasetsResponse> {
  return (await api.get<DatasetsResponse>('/admin/datasets')).data;
}

export async function uploadRecording(name: string, content: string): Promise<{ file: string; rows: number }> {
  return (await api.post('/admin/recordings', { name, content }, { timeout: 60000 })).data;
}

export async function listJobs(): Promise<{ jobs: TrainingJob[]; busy: boolean }> {
  return (await api.get('/admin/jobs')).data;
}

export async function getJob(id: string): Promise<TrainingJob> {
  return (await api.get<{ job: TrainingJob }>(`/admin/jobs/${id}`)).data.job;
}

export async function startJob(type: JobType, params: Record<string, unknown> = {}): Promise<TrainingJob> {
  return (await api.post<{ job: TrainingJob }>('/admin/jobs', { type, params })).data.job;
}

export async function cancelJob(id: string): Promise<TrainingJob> {
  return (await api.post<{ job: TrainingJob }>(`/admin/jobs/${id}/cancel`)).data.job;
}

export async function listModels(): Promise<ModelRelease[]> {
  return (await api.get<{ releases: ModelRelease[] }>('/admin/models')).data.releases;
}

export async function getModel(id: string): Promise<ModelRelease> {
  return (await api.get<{ release: ModelRelease }>(`/admin/models/${id}`)).data.release;
}

export async function promoteModel(id: string): Promise<ModelRelease> {
  return (await api.post<{ release: ModelRelease }>(`/admin/models/${id}/promote`)).data.release;
}

export async function resetModel(kind: ModelKind): Promise<void> {
  await api.post(`/admin/models/reset/${kind}`);
}

export const JOB_LABEL: Record<JobType, string> = {
  fetch_dataset: 'Download dataset',
  process_dmd: 'Process in-car eye videos (DMD)',
  train_verifier: 'Train false-alarm verifier',
  train_eye_state: 'Train eye model',
  calibrate_yawn: 'Calibrate yawn detector',
  process_videos: 'Process video dataset',
  import_uploads: 'Import uploaded recordings',
};

export const MODEL_LABEL: Record<ModelKind, string> = {
  fp_verifier: 'False-alarm verifier',
  eye_state: 'Eye open/closed model',
  yawn_threshold: 'Yawn threshold',
};

// ------------------------------------------------------------------ guided recordings (demo)
export interface DemoStep {
  key: string;
  title: string;
  hint?: string;
  /** What this step teaches the models, in plain words (caption). */
  teaches: string;
  /** Which recording it came from: alert = a look-alike (not drowsy), drowsy = a real closure. */
  video?: 'alert' | 'drowsy';
  /** Seconds in the session video. */
  start: number;
  end: number;
  open: number;
  closed: number;
  sheetFileId: string | null;
}

export interface DemoSession {
  id: string;
  session: string;
  driver: string;
  recorded: string | null;
  complete: boolean;
  duration: number;
  videoFileId: string;
  videoBytes: number;
  publishedAt: string;
  steps: DemoStep[];
}

export async function listDemoSessions(): Promise<DemoSession[]> {
  return (await api.get<{ sessions: DemoSession[] }>('/admin/demo')).data.sessions;
}

/** A demo file (video or crop sheet) as a Blob: the request needs the admin's token. */
export async function getDemoFile(id: string, onProgress?: (share: number) => void): Promise<Blob> {
  const res = await api.get<Blob>(`/admin/demo/files/${id}`, {
    responseType: 'blob',
    onDownloadProgress: (e) => {
      if (onProgress && e.total) onProgress(e.loaded / e.total);
    },
  });
  return res.data;
}

export async function deleteDemoSession(id: string): Promise<void> {
  await api.delete(`/admin/demo/${id}`);
}
