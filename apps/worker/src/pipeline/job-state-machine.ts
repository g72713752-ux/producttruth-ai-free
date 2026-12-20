import { TERMINAL_JOB_STATUSES, type JobStatus } from '@producttruth/shared-contracts';

const ALLOWED_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  QUEUED: ['VALIDATING', 'CANCELLED', 'FAILED'],
  VALIDATING: ['SCRAPING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'],
  SCRAPING: ['INGESTING', 'FAILED', 'CANCELLED'],
  INGESTING: ['NORMALIZING', 'PARTIAL', 'FAILED', 'CANCELLED'],
  NORMALIZING: ['DEDUPLICATING', 'PARTIAL', 'FAILED', 'CANCELLED'],
  DEDUPLICATING: ['ANALYZING', 'PARTIAL', 'FAILED', 'CANCELLED'],
  ANALYZING: ['SCORING', 'PARTIAL', 'FAILED', 'CANCELLED'],
  SCORING: ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  PARTIAL: [],
  FAILED: ['QUEUED'], // Admin retry
  CANCELLED: [],
};

export function assertValidJobTransition(from: JobStatus, to: JobStatus): void {
  if (from === to) return;
  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid analysis job state transition: ${from} -> ${to}`);
  }
}

export function isTerminalStatus(status: JobStatus): boolean {
  return TERMINAL_JOB_STATUSES.has(status);
}

/**
 * Checks if an interrupted non-terminal job (e.g. crashed mid-SCRAPING/ANALYZING)
 * can be recovered back to VALIDATING cleanly without breaking terminal immutability.
 */
export function isRecoverableMidFlightStatus(status: JobStatus): boolean {
  return !isTerminalStatus(status) && status !== 'QUEUED';
}
