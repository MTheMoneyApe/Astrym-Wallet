export const RUNNER_FORBIDDEN_ACTIONS: readonly string[];
export const PHASE_LABELS: { readonly T0: string; readonly T1: string; readonly T2: string };
export const HOST_UI_SNAPSHOT_EXPRESSION: string;
export const HOST_PROBE_CLICK_EXPRESSION: string;
export const HOST_WASM_CLICK_EXPRESSION: string;

export interface HarnessLogEntry {
  kind: string;
  method: string;
  phase: string;
  label: string;
  t: string;
  reason?: string;
  sessionId?: string;
  domain?: string;
  correlation?: string;
  ok?: boolean;
  targetId?: string;
  attachedSessionId?: string | null;
  messageSessionId?: string | null;
  targetType?: string;
  targetUrl?: string;
  hostOpened?: boolean;
  ui?: {
    tag?: string;
    runDisabled?: boolean;
    executionAuthorized?: boolean;
    sdkInitialized?: boolean;
  };
  uiMissing?: boolean;
  note?: string;
  commandId?: unknown;
  error?: unknown;
  outcome?: string;
}

export interface SessionFields {
  sessionId: string;
  targetId: string;
  targetType: string;
  messageSessionId: string | null;
  attachedSessionId: string | null;
}

export interface KillResult {
  ok: boolean;
  pid?: number;
  taskkillVia?: string;
  taskkillExitCode?: number;
  chromeDeathVerified?: boolean;
  skipped?: boolean;
}

export interface KillDeps {
  platform?: string;
  spawnFn?: unknown;
  setTimeoutFn?: unknown;
  clearTimeoutFn?: unknown;
  timeoutMs?: number;
}

export interface SmokeCleanupReport {
  labProfileDiscarded?: boolean;
  domainStatus?: unknown;
  profileError?: string;
}

export interface SmokeCleanupResult {
  sequence: string[];
  cdpClosed: boolean;
  killAwaited: boolean;
  profileDiscarded: boolean;
  profileError: string | null;
}

export interface AuditedCommandEvidence {
  hasPositiveNetworkEnable: boolean;
  networkEnableSuccess: Array<{ correlation?: string; ok?: boolean }>;
  networkEnable: Array<{ correlation?: string; ok?: boolean }>;
  orphanResults: Array<{ correlation?: string }>;
}

export interface PhaseSequenceResult {
  phases: string[];
  t2Outcome: string;
  storageOpenExecuted: boolean;
  clientNewExecuted: boolean;
}

export class MemoryLog {
  write(obj: object): void;
  close(): void;
  entries(): HarnessLogEntry[];
  ofKind(kind: string): HarnessLogEntry[];
}

export class NdjsonLog {
  constructor(filePath: string);
  write(obj: object): void;
  close(): void;
}

export class CdpConnection {
  constructor(
    wsUrl: string | null,
    log: { write: (obj: object) => void; close?: () => void },
    meta?: { extensionId?: string | null },
  );
  sessions: Map<
    string,
    { targetId: string | null; type: string | null; url: string | null; configured: boolean }
  >;
  domainStatus: unknown[];
  configuredSessions: Set<string>;
  hostTargetId: string | null;
  hasPendingSetups: boolean;
  pendingSetupSessionIds: string[];
  useFakeTransport(transport: { send: (data: string) => void; close?: () => void }): void;
  onMessage(raw: string): void;
  handleEvent(msg: object): void;
  waitForPendingSetups(): Promise<void>;
  send(method: string, params?: object, sessionId?: string | null): Promise<unknown>;
  tryDomain(
    sessionId: string,
    targetMeta: { targetId: string | null; type: string | null; url: string | null },
    domainMethod: string,
  ): Promise<unknown>;
  close(): void;
}

export function parseArgs(argv: string[]): { wasmOnly?: boolean; smoke?: boolean };
export function sanitizeCommandParams(method: string, params: object): object;
export function resolveEventSessionFields(msg: object, sessions: Map<string, object>): SessionFields;
export function writePhaseMarker(
  log: { write: (obj: object) => void },
  fields: {
    phase: 'T0' | 'T1' | 'T2';
    label?: string;
    targetId?: string | null;
    sessionId?: string | null;
    hostOpened?: boolean;
    ui?: object | null;
    outcome?: string | null;
  },
  now?: () => string,
): HarnessLogEntry;
export function collectAuditedCommandEvidence(entries: object[]): AuditedCommandEvidence;
export function assertSmokeHostUiGates(ui: object): void;
export function assertWasmOnlySafetyGates(ui: object, opts?: { allowWasmReady?: boolean }): void;
export function runWasmOnlyPhaseSequence(deps: {
  log: { write: (obj: object) => void };
  now?: () => string;
  resolveHostMeta: () => { targetId: string; sessionId: string; hostOpened: boolean };
  readUi: () => Promise<unknown>;
  runProbe: () => Promise<void>;
  runWasmInit: () => Promise<void>;
}): Promise<PhaseSequenceResult>;
export function killProcessTree(
  child: { pid?: number } | null | undefined,
  deps?: KillDeps,
): Promise<KillResult>;
export function runSmokeCleanup(
  ctx: {
    cdp?: { close?: () => void; domainStatus?: unknown; eventCounts?: unknown } | null;
    chromeChild?: { pid?: number } | null;
    labProfile?: string | null;
    report: SmokeCleanupReport;
  },
  deps?: {
    killProcessTreeFn?: unknown;
    rmSyncFn?: unknown;
    delayFn?: (ms: number) => Promise<void>;
    postKillDelayMs?: number;
  },
): Promise<SmokeCleanupResult>;
