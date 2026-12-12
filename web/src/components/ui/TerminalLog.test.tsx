import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TerminalLog, classifyLine, currentStep } from './TerminalLog';

const LOG = [
  '',
  '▶ Step 1/2: Train eye open/closed model',
  'mlp    hidden=64 alpha=0.001  val acc 0.983  webcam-quality 0.977',
  "{'images': 455}",
  'processed 4, failed 0 → data/raw/guided',
  'WARNING: Logging before InitGoogle()',
  '',
  '▶ Step 2/2: Train false-alarm verifier',
  'Traceback (most recent call last):',
  '✖ step failed: exit code 1',
].join('\n');

describe('classifyLine', () => {
  it('tells steps, errors, warnings, results and metrics apart', () => {
    expect(classifyLine('▶ Step 1/2: Train eye model')).toBe('step');
    expect(classifyLine('== Eye dataset (all sessions)')).toBe('step');
    expect(classifyLine('Traceback (most recent call last):')).toBe('error');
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

describe('currentStep', () => {
  it('returns the latest step header', () => {
    expect(currentStep(LOG.split('\n'))).toEqual({ index: 2, total: 2, label: 'Train false-alarm verifier' });
    expect(currentStep(['no steps here'])).toBeNull();
  });
});

describe('TerminalLog', () => {
  it('shows the job, its state, the step and numbered lines', () => {
    render(<TerminalLog text={LOG} title="Train eye open/closed model" state="failed" />);
    expect(screen.getByText('FAILED')).toBeInTheDocument();
    expect(screen.getByText('Step 2/2')).toBeInTheDocument();
    expect(screen.getByTestId('job-log')).toHaveTextContent('Traceback (most recent call last):');
    expect(screen.getByText(/2 errors/)).toBeInTheDocument();
  });

  it('filters to errors and warnings', () => {
    render(<TerminalLog text={LOG} title="job" state="failed" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show errors and warnings only' }));
    const log = screen.getByTestId('job-log');
    expect(log).toHaveTextContent('Traceback');
    expect(log).toHaveTextContent('WARNING');
    expect(log).not.toHaveTextContent('val acc');
  });

  it('shows a waiting prompt before the first line', () => {
    render(<TerminalLog text="" title="job" state="queued" emptyText="Queued: waiting for the training worker…" />);
    expect(screen.getByText('QUEUED')).toBeInTheDocument();
    expect(screen.getByTestId('job-log')).toHaveTextContent('Queued: waiting for the training worker…');
  });
});
