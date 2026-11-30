import { DocTypeMapping, IntegrationProfile } from '../../types/integration-profile.model';

// Review rules of the wizard's last step: every section has a confidence; below the threshold the admin must
// mark it reviewed. A review is tied to a signature of the section's data, so any later edit invalidates it.
export const REVIEW_THRESHOLD = 80;

export type SectionKey = 'tenant' | 'systems' | 'objects' | 'import' | 'view';

export const SECTION_KEYS: SectionKey[] = ['tenant', 'systems', 'objects', 'import', 'view'];

export interface ReviewState {
  version: number;
  reviews: Partial<Record<SectionKey, string>>;
  tenantConfidence?: number | null;
}

export interface ReviewSection {
  key: SectionKey;
  confidence: number;
  required: boolean;
  reviewed: boolean;
}

export function reviewState(p: IntegrationProfile): ReviewState {
  const w = p.wizard as Partial<ReviewState> | null | undefined;
  if (w?.version === 1 && w.reviews) return w as ReviewState;
  const state: ReviewState = { version: 1, reviews: { ...(w?.reviews ?? {}) }, tenantConfidence: w?.tenantConfidence ?? null };
  p.wizard = state as unknown as Record<string, unknown>;
  return state;
}

export function pairMappings(p: IntegrationProfile, system: string, object: string): DocTypeMapping[] {
  return p.solutions[system]?.businessObjects[object]?.documentTypes ?? [];
}

export function selectedMappings(p: IntegrationProfile): DocTypeMapping[] {
  return p.systems.flatMap((s) => p.businessObjects.flatMap((o) => pairMappings(p, s, o.value)));
}

// Pairs (system x business object) that have no document type yet.
export function emptyPairs(p: IntegrationProfile): { system: string; object: string }[] {
  return p.systems.flatMap((s) => p.businessObjects.filter((o) => !pairMappings(p, s, o.value).length).map((o) => ({ system: s, object: o.value })));
}

// Lowest keyword confidence; a keyword the admin set by hand counts as 100.
export function recomputeImportConfidence(m: DocTypeMapping): void {
  m.importConfidence = m.keywords.length ? Math.min(...m.keywords.map((k) => k.confidence ?? 100)) : 0;
}

export function sectionConfidence(p: IntegrationProfile, key: SectionKey): number {
  const docs = selectedMappings(p);
  switch (key) {
    case 'tenant':
      return reviewState(p).tenantConfidence ?? 100;
    case 'systems':
    case 'objects':
      return 100;
    case 'import':
      if (!docs.length || emptyPairs(p).length) return 0;
      return Math.min(...docs.map((d) => Math.min(d.matchConfidence ?? 100, d.importConfidence ?? 100)));
    case 'view':
      if (!docs.length) return 0;
      return Math.min(...docs.map((d) => (d.queryId ? d.viewConfidence ?? 100 : 0)));
  }
}

function signature(p: IntegrationProfile, key: SectionKey): string {
  const systems = [...p.systems].sort();
  const objects = [...p.businessObjects].map((o) => o.value).sort();
  const data =
    key === 'tenant'
      ? { name: p.name, identifier: p.identifier }
      : key === 'systems'
        ? { systems, defaultSystem: p.defaultSystem }
        : key === 'objects'
          ? objects
          : systems.map((s) =>
              objects.map((o) =>
                pairMappings(p, s, o).map((d) =>
                  key === 'import'
                    ? [d.documentTypeId, d.keywords.map((k) => [k.keywordId, k.source, k.lobProperty ?? ''])]
                    : [d.documentTypeId, d.queryId ?? ''],
                ),
              ),
            );
  return JSON.stringify({ confidence: sectionConfidence(p, key), data });
}

export function reviewSections(p: IntegrationProfile): ReviewSection[] {
  const reviews = reviewState(p).reviews;
  return SECTION_KEYS.map((key) => {
    const confidence = sectionConfidence(p, key);
    return { key, confidence, required: confidence < REVIEW_THRESHOLD, reviewed: reviews[key] === signature(p, key) };
  });
}

export function pendingReviews(p: IntegrationProfile): ReviewSection[] {
  return reviewSections(p).filter((s) => s.required && !s.reviewed);
}

export function setReviewed(p: IntegrationProfile, key: SectionKey, reviewed: boolean): void {
  const state = reviewState(p);
  if (reviewed) state.reviews[key] = signature(p, key);
  else delete state.reviews[key];
}
