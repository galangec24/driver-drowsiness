import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import * as adminApi from '../../api/admin';
import { renderWithProviders } from '../../test/utils';
import { RecordingsTab, clock, stepAt } from './RecordingsTab';

const spies: Array<{ mockRestore: () => void }> = [];
function spy<K extends keyof typeof adminApi>(name: K) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = vi.spyOn(adminApi, name as any);
  spies.push(s);
  return s;
}

const STEPS: adminApi.DemoStep[] = [
  { key: 'calibrate', title: 'Look ahead, eyes open', teaches: 'Your normal open eyes.', video: 'alert', start: 4, end: 34, open: 150, closed: 0, sheetFileId: 's1' },
  { key: 'left-eye-shut', title: 'Close your LEFT eye only', teaches: 'One eye shut is NOT drowsiness.', video: 'alert', start: 38, end: 58, open: 21, closed: 27, sheetFileId: 's2' },
  { key: 'rubbing', title: 'Rub one eye, then the other', teaches: 'A hand is not an eye.', video: 'alert', start: 115, end: 130, open: 0, closed: 0, sheetFileId: null },
  { key: 'eyes-closed', title: 'Close BOTH eyes for 4 s, open 3 s', teaches: 'Real closures.', video: 'drowsy', start: 196, end: 236, open: 57, closed: 114, sheetFileId: 's3' },
];
const SESSION: adminApi.DemoSession = {
  id: 'd1',
  session: 'galang-20261212-1509',
  driver: 'galang',
  recorded: '2026-12-12T15:13:00Z',
  complete: true,
  duration: 260,
  videoFileId: 'v1',
  videoBytes: 5_500_000,
  publishedAt: '2026-12-12T16:00:00Z',
  steps: STEPS,
};

beforeEach(() => {
  localStorage.setItem('gd:token', 't');
  localStorage.setItem('gd:user', JSON.stringify({ id: 'u1', name: 'Ada', email: 'a@x.co', role: 'admin', createdAt: '' }));
  // jsdom has no blob URLs or media playback.
  URL.createObjectURL = vi.fn(() => 'blob:demo');
  URL.revokeObjectURL = vi.fn();
  spies.push(vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined));
  spy('getDemoFile').mockResolvedValue(new Blob(['x']));
  spy('listModels').mockResolvedValue([
    {
      id: 'm1',
      kind: 'eye_state',
      status: 'candidate',
      jobId: 'j1',
      createdAt: '',
      promotedAt: null,
      summary: { inCarAccuracy: 0.978, inCarLiveAccuracy: 0.932, data: ['eyes_v1', 'eyes_dmd', 'eyes_guided'] },
    },
  ]);
  spy('getModel').mockResolvedValue({
    id: 'm1',
    kind: 'eye_state',
    status: 'candidate',
    jobId: 'j1',
    createdAt: '',
    promotedAt: null,
    summary: {},
    metrics: { test_by_dataset: [{ dataset: 'data/eyes_guided', candidate: { accuracy: 0.991 }, live: { accuracy: 0.793 } }] },
  });
});
afterEach(() => {
  // Only this file's mocks: restoreAllMocks would also undo the shared setup's browser stubs.
  while (spies.length) spies.pop()!.mockRestore();
  localStorage.clear();
});

test('helpers: clock and the step playing at a time (its "get ready" included)', () => {
  expect(clock(38)).toBe('0:38');
  expect(clock(196.7)).toBe('3:16');
  expect(stepAt(STEPS, 0)?.key).toBe('calibrate');
  expect(stepAt(STEPS, 35)?.key).toBe('left-eye-shut'); // getting ready for step 2
  expect(stepAt(STEPS, 60)?.key).toBe('left-eye-shut'); // after it, before the next "get ready"
  expect(stepAt(STEPS, 200)?.key).toBe('eyes-closed');
});

test('shows before/after results, the video with a caption that follows it, and chapters', async () => {
  spy('listDemoSessions').mockResolvedValue([SESSION]);
  renderWithProviders(<RecordingsTab />);

  await waitFor(() => expect(screen.getByText('99.1%')).toBeInTheDocument());
  expect(screen.getByText('79.3%')).toBeInTheDocument();
  expect(screen.getByText('97.8%')).toBeInTheDocument();
  expect(screen.getByText('93.2%')).toBeInTheDocument();
  expect(screen.getByText('369')).toBeInTheDocument(); // 228 open + 141 closed crops

  const video = (await screen.findByTestId('demo-video')) as HTMLVideoElement;
  expect(screen.getByTestId('demo-caption')).toHaveTextContent('Step 1/4');
  expect(screen.getByTestId('demo-caption')).toHaveTextContent('Not drowsy: must stay quiet');

  video.currentTime = 200;
  fireEvent.timeUpdate(video);
  const caption = screen.getByTestId('demo-caption');
  expect(caption).toHaveTextContent('Close BOTH eyes for 4 s, open 3 s');
  expect(caption).toHaveTextContent('Drowsy: must alert');

  // Chapters jump the video; a step without crops says why.
  const chapters = within(screen.getByRole('list'));
  await userEvent.click(chapters.getByRole('button', { name: /Close your LEFT eye only/ }));
  expect(video.currentTime).toBe(38);
  fireEvent.seeked(video); // a browser fires this after the jump; jsdom doesn't
  expect(screen.getByTestId('demo-caption')).toHaveTextContent('One eye shut is NOT drowsiness.');
  expect(chapters.getByRole('button', { name: /Rub one eye/ })).toHaveTextContent('no eye crops');
  expect(
    await screen.findByAltText(/Eye crops labelled Open and Closed from Close your LEFT eye only/),
  ).toBeInTheDocument();
});

test('a recording can be removed (after confirming)', async () => {
  spy('listDemoSessions').mockResolvedValue([SESSION]);
  const del = spy('deleteDemoSession').mockResolvedValue(undefined);
  spies.push(vi.spyOn(window, 'confirm').mockReturnValue(true));
  renderWithProviders(<RecordingsTab />);

  await userEvent.click(await screen.findByRole('button', { name: /Remove/ }));
  expect(del).toHaveBeenCalledWith('d1', expect.anything());
});

test('explains how to publish when there is nothing yet', async () => {
  spy('listDemoSessions').mockResolvedValue([]);
  renderWithProviders(<RecordingsTab />);
  expect(await screen.findByText('No recordings published yet')).toBeInTheDocument();
  expect(screen.getByText(/npm run demo:publish/)).toBeInTheDocument();
});
