export const SCHEMA_VERSION: string;
export const ABSENCE_LIMIT: string;

export interface AnalyzeViolation {
  code?: string;
  class?: string;
  detail?: string;
}

export interface AnalyzeWarning {
  code?: string;
  detail?: string;
  line?: number;
  reason?: string;
  requestId?: string;
  window?: string;
}

export interface AnalyzeNetworkRequest {
  requestId?: string;
  class?: string;
  window?: string;
  url?: string;
  incomplete?: boolean;
  status?: number | null;
  failed?: boolean;
  duplicates?: unknown[];
  conflicts?: unknown[];
  urlMutations?: unknown[];
  redirectAmbiguous?: boolean;
}

export interface AnalyzeTargetRef {
  targetId?: string;
  knownTarget?: boolean;
}

export interface AnalyzeReport {
  schemaVersion: string;
  verdict: string;
  phaseSource?: string;
  phaseConfidence?: string;
  phases: { T0: { t?: string }; T1?: unknown; T2?: unknown } | null;
  limits: string[];
  networkRequests: AnalyzeNetworkRequest[];
  violations: AnalyzeViolation[];
  warnings: AnalyzeWarning[];
  targetDiff: {
    preT1: AnalyzeTargetRef[];
    newTargetIdsPostT1: AnalyzeTargetRef[];
    attachesPostT1: AnalyzeTargetRef[];
  };
  parseErrors: unknown[];
  uiEvidence: { source?: string; runDisabled?: boolean | null };
  networkEnable: { status?: string };
}

export interface CorrelatedNetwork {
  requests: AnalyzeNetworkRequest[];
  warnings: AnalyzeWarning[];
}

export interface ResourceClass {
  class: string;
}

export function parseAnalyzeArgs(argv: string[]): {
  extensionId?: string | null;
  input?: string;
  output?: string;
};
export function parseNdjsonText(text: string): {
  rows: Array<{ kind?: string }>;
  parseErrors: Array<{ line?: number; reason?: string }>;
};
export function classifyResourceUrl(url: string, extensionId: string | null): ResourceClass;
export function correlateNetwork(rows: object[], opts?: { extensionId?: string | null }): CorrelatedNetwork;
export function analyzeNdjsonText(
  text: string,
  options?: { extensionId?: string | null; inputLabel?: string },
): AnalyzeReport;
