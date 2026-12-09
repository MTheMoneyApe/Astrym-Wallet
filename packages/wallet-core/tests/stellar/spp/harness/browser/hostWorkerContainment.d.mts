export type WorkerClass =
  | 'SDK_REAL'
  | 'DEPENDENCY_REAL'
  | 'HARNESS_CONTROL'
  | 'UNTRACKED'
  | 'NOT_IDENTIFIED';

export function classifyWorkerScript(script: string): WorkerClass;

export interface HostWorkerSnapshotEntry {
  class: string;
  script: string;
  sessionId: string;
  terminated: boolean;
}

export interface HostContainment {
  readonly sessionId: string;
  readonly closed: boolean;
  snapshot(): HostWorkerSnapshotEntry[];
  emergencyClose(reason?: string): { ok: boolean; terminatedNow: number; idempotent?: boolean };
  dispatch(raw: unknown): Promise<{
    ok: boolean;
    response: { error?: { code?: string } };
  }>;
  uninstall(): void;
  realmCoverage: { nestedWorkersInsideDedicatedWorker: boolean };
}

export function createHostContainment(options?: { broker?: object }): HostContainment;
