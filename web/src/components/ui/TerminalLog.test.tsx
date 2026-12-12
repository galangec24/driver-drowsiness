import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { TerminalLog, classifyLine, currentStep, formatDuration, splitStamp, stepMarks } from './TerminalLog';

const T0 = '2026-12-12T07:55:48.000Z';
const T1 = '2026-12-12T07:55:50.000Z';
const T2 = '2026-12-12T07:56:45.000Z';

const LOG = [
  '',
  `▶ Step 1/2: Export parent false-alarm labels @ ${T0}`,
  'mlp    hidden=64 alpha=0.001  val acc 0.983  webcam-quality 0.977',
  "{'images': 455}",
  'processed 4, failed 0 → data/raw/guided',
  'WARNING: Logging before InitGoogle()',
  '',
  `▶ Step 2/2: Train false-alarm verifier @ ${T1}`,
  'OpenBLAS error: Memory allocation still failed after 10 retries, giving up.',
  `✖ exited with code 1 @ ${T2}`,
].join('\n');

describe('classifyLine', () => {
  it('tells steps, errors, warnings, results and metrics apart', () => {
    expect(classifyLine('▶ Step 1/2: Train eye model')).toBe('step');
    expect(classifyLine('== Eye dataset (all sessions)')).toBe('step');
    expect(classifyLine('Traceback (most recent call last):')).toBe('error');
    expect(classifyLine('OpenBLAS error: Memory allocation still failed')).toBe('error');
    expect(classifyLine('✖ Cancelled by admin')).toBe('error');
    expect(classifyLine('WARNING: Logging before InitGoogle()')).toBe('warn');
    expect(classifyLine('✔ Candidate eye_state model saved.')).toBe('ok');
    expect(classifyLine('mlp hidden=64  val acc 0.983')).toBe('metric');
    expect(classifyLine("{'images': 455}")).toBe('data');
    expect(classifyLine('4 videos to process')).toBe('plain');
  });

  it('reads "failed 0" as a success, not an error', () => {
    expect(classifyLine('processed 4, failed 0 → data/raw/guided')).toBe('ok');
    expect(classifyLine('processed 3, failed 1')).toBe('error');
  });
});

describe('steps and times', () => {
  it('splits the runner stamp off a line', () => {
    expect(splitStamp(`▶ Step 1/2: Export @ ${T0}`)).toEqual({ text: '▶ Step 1/2: Export', at: Date.parse(T0) });
    expect(splitStamp('plain line')).toEqual({ text: 'plain line', at: null });
  });

  it('lists step headers with their start times, latest last', () => {
    const marks = stepMarks(LOG.split('\n'));
    expect(marks.map((m) => [m.index, m.label, m.at])).toEqual([
      [1, 'Export parent false-alarm labels', Date.parse(T0)],
      [2, 'Train false-alarm verifier', Date.parse(T1)],
    ]);
    expect(currentStep(LOG.split('\n'))?.index).toBe(2);
    expect(currentStep(['no steps here'])).toBeNull();
  });

  it('formats durations for people', () => {
    expect(formatDuration(57_000)).toBe('57s');
    expect(formatDuration(74_000)).toBe('1m 14s');
    expect(formatDuration(3_720_000)).toBe('1h 2m');
  });
});

describe('TerminalLog', () => {
  it('says where a failed job stopped, when, and after how long', () => {
    render(<TerminalLog text={LOG} title="Train false-alarm verifier" state="failed" />);
    expect(screen.getByText('FAILED')).toBeInTheDocument();
    const timeline = screen.getByTestId('job-timeline');
    expect(timeline).toHaveTextContent('Stopped at step 2 of 2 (Train false-alarm verifier)');
    expect(timeline).toHaveTextContent('after 57s');
    // step 1 done in 2s, step 2 failed after 55s
    const rows = within(timeline).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('✓');
    expect(rows[0]).toHaveTextContent('2s');
    expect(rows[1]).toHaveTextContent('✕');
    expect(rows[1]).toHaveTextContent('55s');
    expect(screen.getByTestId('job-log')).toHaveTextContent('OpenBLAS error');
    expect(screen.getByTestId('job-log')).not.toHaveTextContent(T1); // stamps become a time column
  });

  it('shows the running step and the steps still to come', () => {
    const running = [`▶ Step 1/3: Eye crops @ ${T0}`, 'working…'].join('\n');
    render(<TerminalLog text={running} title="job" state="running" />);
    const timeline = screen.getByTestId('job-timeline');
    expect(timeline).toHaveTextContent('Running step 1 of 3');
    const rows = within(timeline).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByLabelText('running')).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent('not started');
  });

  it('filters to errors and warnings', () => {
    render(<TerminalLog text={LOG} title="job" state="failed" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show errors and warnings only' }));
    const log = screen.getByTestId('job-log');
    expect(log).toHaveTextContent('OpenBLAS');
    expect(log).toHaveTextContent('WARNING');
    expect(log).not.toHaveTextContent('val acc');
  });

  it('shows a waiting prompt before the first line', () => {
    render(
      <TerminalLog
        text=""
        title="job"
        state="queued"
        createdAt={T0}
        emptyText="Queued: waiting for the training worker…"
      />,
    );
    expect(screen.getByText('QUEUED')).toBeInTheDocument();
    expect(screen.getByTestId('job-timeline')).toHaveTextContent('Waiting for the training worker since');
    expect(screen.getByTestId('job-log')).toHaveTextContent('Queued: waiting for the training worker…');
  });
});
