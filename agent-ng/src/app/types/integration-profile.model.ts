// Integration profile as stored by the BFF (bff/Profiles/ProfileModels.cs, camelCase JSON).
export interface TenantIdentifier {
  hostName: string;
  pathParam: string;
  queryParam: string;
}

export interface BusinessObjectRef {
  label: string;
  value: string;
  custom: boolean;
  description?: string | null;
}

export type KeywordSource = 'lob' | 'document' | 'manual';

export interface KeywordMapping {
  keywordId: string;
  name: string;
  dataType: string;
  required: boolean;
  source: KeywordSource;
  lobProperty?: string | null;
  confidence?: number | null;
}

export interface DocTypeMapping {
  documentTypeId: string;
  documentTypeName: string;
  recordKeywordId?: string | null;
  keywords: KeywordMapping[];
  queryId?: string | null;
  queryName?: string | null;
  queryFilterInputId?: string | null;
  matchConfidence?: number | null;
  importConfidence?: number | null;
  viewConfidence?: number | null;
}

export interface SystemSolution {
  businessObjects: Record<string, { documentTypes: DocTypeMapping[] }>;
}

export interface ApplyResult {
  ok: boolean;
  pending?: boolean;
  error?: string | null;
  backup?: string | null;
  at: string;
}

export interface IntegrationProfile {
  id: string;
  name: string;
  lob: string;
  identifier: TenantIdentifier;
  lobTenantName: string;
  appDescription?: string | null;
  recordIdProperty: string;
  businessObjects: BusinessObjectRef[];
  systems: string[];
  defaultSystem: string;
  solutions: Record<string, SystemSolution>;
  wizard?: Record<string, unknown> | null;
  updatedAt?: string | null;
  applied?: Record<string, ApplyResult> | null;
}

// A1 tenant identifier result (POST /api/admin/tenant/identify).
export interface TenantResult {
  lob: string;
  lobLabel: string;
  hostName: string;
  pathParam: string;
  queryParam: string;
  confidence: number;
  tenantName: string;
}

// Live ECM catalog of one system config (POST /api/admin/catalog, also returned by prepare).
export interface CatalogKeyword {
  id: string;
  label: string;
  dataType: string;
  required: boolean;
}

export interface CatalogDocType {
  id: string;
  name: string;
  keywords: CatalogKeyword[];
}

export interface CatalogQuery {
  id: string;
  name?: string;
  inputs?: { id: string; name: string }[];
}

export interface SystemCatalog {
  system: string;
  doctypes: CatalogDocType[];
  queries: CatalogQuery[];
  recordKeywordId?: string | null;
  recordIdProperty?: string | null;
}

export interface PairResult {
  system: string;
  businessObject: string;
  documentTypes: number;
  importConfidence: number;
  viewConfidence: number;
  notes: string[];
}

export interface PrepareResult {
  solutions: Record<string, SystemSolution>;
  pairs: PairResult[];
  errors: string[];
  catalogs: Record<string, SystemCatalog>;
  seconds: number;
}

// One NDJSON line of POST /api/admin/prepare/stream.
export interface PrepareEvent {
  phase: 'catalog' | 'match' | 'import' | 'view' | 'result';
  status: 'start' | 'done' | 'warn' | 'error';
  system?: string;
  businessObject?: string;
  objectLabel?: string;
  documentType?: string;
  name?: string;
  count?: number;
  confidence?: number;
  detail?: string;
  result?: PrepareResult;
}

export interface SaveProfileResponse {
  profile: IntegrationProfile;
  warnings: { message: string }[];
}
