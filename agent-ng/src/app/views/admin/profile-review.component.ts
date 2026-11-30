import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, Output, TemplateRef, ViewChild } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { ProfileAdminService } from '../../services/profile-admin.service';
import {
  CatalogDocType,
  CatalogQuery,
  DocTypeMapping,
  IntegrationProfile,
  KeywordMapping,
  KeywordSource,
  SystemCatalog,
} from '../../types/integration-profile.model';
import { lobLabel } from './lob-label';
import {
  emptyPairs,
  pairMappings,
  pendingReviews,
  recomputeImportConfidence,
  REVIEW_THRESHOLD,
  ReviewSection,
  reviewSections,
  SectionKey,
  selectedMappings,
  setReviewed,
} from './review-model';

type Busy = '' | 'sources' | 'queries' | 'add';

// Step 3 of the profile wizard: what AI prepared, per-section confidence and review, and the editors.
@Component({
  selector: 'agent-profile-review',
  templateUrl: './profile-review.component.html',
  styleUrls: ['./admin.shared.scss', './profile-review.component.scss'],
  standalone: false,
})
export class ProfileReviewComponent implements OnChanges {
  @Input({ required: true }) draft!: IntegrationProfile;
  @Input() catalogs: Record<string, SystemCatalog> = {};
  @Input() tenantBusy = false;
  @Output() readonly changed = new EventEmitter<void>();
  @Output() readonly identify = new EventEmitter<void>();
  @Output() readonly editStep = new EventEmitter<number>();

  readonly threshold = REVIEW_THRESHOLD;
  readonly sources: KeywordSource[] = ['lob', 'document', 'manual'];
  readonly icons: Record<SectionKey, string> = {
    tenant: 'globe',
    systems: 'database',
    objects: 'dataset_linked',
    import: 'database_upload',
    view: 'table',
  };

  expanded = new Set<SectionKey>();
  showSections = false;
  system = '';
  object = '';
  busy: Busy = '';
  working = new Set<string>();
  addGhosts: number[] = [];

  addSearch = '';
  addSelection = new Set<string>();
  @ViewChild('addDialog') private addTpl?: TemplateRef<unknown>;
  private addRef?: MatDialogRef<unknown>;

  constructor(
    private readonly admin: ProfileAdminService,
    private readonly translate: TranslateService,
    private readonly dialog: MatDialog,
    private readonly snackBar: MatSnackBar,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnChanges(): void {
    if (!this.draft.systems.includes(this.system)) this.system = this.draft.defaultSystem || this.draft.systems[0] || '';
    if (!this.draft.businessObjects.some((o) => o.value === this.object)) this.object = this.draft.businessObjects[0]?.value ?? '';
  }

  // ---- Overview ----

  get sections(): ReviewSection[] {
    return reviewSections(this.draft);
  }

  get pending(): ReviewSection[] {
    return pendingReviews(this.draft);
  }

  get pendingNames(): string {
    return this.pending.map((s) => this.translate.instant(`admin.review.sections.${s.key}.title`)).join(', ');
  }

  get objectNames(): string {
    return this.draft.businessObjects.map((o) => o.label || o.value).join(', ');
  }

  get mappingCount(): number {
    return selectedMappings(this.draft).length;
  }

  get queryCount(): number {
    return selectedMappings(this.draft).filter((d) => !!d.queryId).length;
  }

  get lobName(): string {
    return lobLabel(this.translate, this.draft.lob);
  }

  // Gaps that still need the admin: pairs without document types, types without record keyword or query.
  get notes(): string[] {
    const p = this.draft;
    const label = (value: string) => p.businessObjects.find((o) => o.value === value)?.label || value;
    const notes = emptyPairs(p).map((x) => this.translate.instant('admin.review.notes.noDocs', { object: label(x.object), system: x.system }));
    for (const system of p.systems) {
      for (const o of p.businessObjects) {
        for (const d of pairMappings(p, system, o.value)) {
          if (!d.recordKeywordId) notes.push(this.translate.instant('admin.review.notes.noRecord', { doc: this.mappingName(d, o.value), object: o.label || o.value }));
          if (!d.queryId) notes.push(this.translate.instant('admin.review.notes.noQuery', { doc: this.mappingName(d, o.value) }));
        }
      }
    }
    return notes;
  }

  summary(key: SectionKey): string {
    const p = this.draft;
    const docs = selectedMappings(p);
    const t = (k: string, params?: object) => this.translate.instant(`admin.review.sections.${key}.${k}`, params);
    switch (key) {
      case 'tenant':
        return t(p.identifier.pathParam || p.identifier.queryParam ? 'summaryParams' : 'summary', {
          host: p.identifier.hostName || '\u2014',
          lob: this.lobName,
        });
      case 'systems':
        return t('summary', { count: p.systems.length, default: p.defaultSystem });
      case 'objects':
        return t('summary', { names: this.objectNames });
      case 'import':
        return t('summary', { docs: docs.length, keywords: docs.reduce((n, d) => n + d.keywords.length, 0), systems: p.systems.length });
      case 'view':
        return t('summary', { withQuery: this.queryCount, docs: docs.length });
    }
  }

  toggle(key: SectionKey): void {
    if (this.expanded.has(key)) this.expanded.delete(key);
    else this.expanded.add(key);
  }

  openPending(): void {
    this.showSections = true;
    this.pending.forEach((s) => this.expanded.add(s.key));
    const first = this.pending[0]?.key;
    if (first) this.focusSection(first);
  }

  // Opens a section and brings it into view (used by the wizard when saving finds a problem).
  focusSection(key: SectionKey): void {
    this.showSections = true;
    this.expanded.add(key);
    this.cdr.detectChanges();
    const el = document.getElementById(`rv-${key}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    (el?.querySelector('.rv__toggle') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  markReviewed(key: SectionKey, reviewed: boolean): void {
    setReviewed(this.draft, key, reviewed);
    this.changed.emit();
  }

  trackKey = (_: number, s: ReviewSection) => s.key;
  trackDoc = (_: number, d: DocTypeMapping) => d.documentTypeId;
  trackKeyword = (_: number, k: KeywordMapping) => k.keywordId;

  // ---- Import / view editors ----

  get catalog(): SystemCatalog | undefined {
    return this.catalogs[this.system];
  }

  get queries(): CatalogQuery[] {
    return this.catalog?.queries ?? [];
  }

  get currentDocs(): DocTypeMapping[] {
    return pairMappings(this.draft, this.system, this.object);
  }

  get objectLabel(): string {
    const o = this.draft.businessObjects.find((b) => b.value === this.object);
    return o?.label || o?.value || '';
  }

  // One mapping per (business object, document type), shown as "Account-Invoices".
  mappingName(doc: DocTypeMapping, object = this.object): string {
    const o = this.draft.businessObjects.find((b) => b.value === object);
    return `${o?.label || o?.value || object}-${doc.documentTypeName}`;
  }

  // Cursory overview: per business object, the mapped document types of the default system.
  get glance(): { object: string; docs: { name: string; confidence: number; low: boolean; query: string }[] }[] {
    const p = this.draft;
    const system = p.defaultSystem || p.systems[0] || '';
    return p.businessObjects.map((o) => ({
      object: o.label || o.value,
      docs: pairMappings(p, system, o.value).map((d) => {
        const confidence = Math.min(d.matchConfidence ?? 100, d.importConfidence ?? 100, d.queryId ? (d.viewConfidence ?? 100) : 0);
        return { name: d.documentTypeName, confidence, low: confidence < REVIEW_THRESHOLD, query: d.queryName || d.queryId || '' };
      }),
    }));
  }

  sourceLabel(source: KeywordSource): string {
    return this.translate.instant(`admin.review.import.source.${source}`, { lob: this.lobName });
  }

  setSource(doc: DocTypeMapping, k: KeywordMapping, source: KeywordSource): void {
    k.source = source;
    if (source !== 'lob') k.lobProperty = null;
    k.confidence = 100;
    recomputeImportConfidence(doc);
    this.changed.emit();
  }

  setLobProperty(doc: DocTypeMapping, k: KeywordMapping, value: string): void {
    k.lobProperty = value.trim() || null;
    k.confidence = 100;
    recomputeImportConfidence(doc);
    this.changed.emit();
  }

  setQuery(doc: DocTypeMapping, queryId: string | null): void {
    const query = this.queries.find((q) => q.id === queryId);
    const record = doc.keywords.find((k) => k.keywordId === doc.recordKeywordId);
    const input = query?.inputs?.find((i) => i.id === doc.recordKeywordId || (!!record && i.name === record.name));
    doc.queryId = query?.id ?? null;
    doc.queryName = query?.name ?? null;
    doc.queryFilterInputId = input?.id ?? null;
    doc.viewConfidence = 100;
    this.changed.emit();
  }

  // Shown under the query: which keyword filters it, or why it can't filter by the record.
  filterHint(doc: DocTypeMapping): string {
    if (!doc.queryId) return this.translate.instant('admin.review.view.noQuery');
    const record = doc.keywords.find((k) => k.keywordId === doc.recordKeywordId);
    const name = record?.name ?? this.translate.instant('admin.review.view.recordId');
    return this.translate.instant(doc.queryFilterInputId ? 'admin.review.view.filteredBy' : 'admin.review.view.noFilter', { keyword: name });
  }

  removeDoc(doc: DocTypeMapping): void {
    const pair = this.draft.solutions[this.system]?.businessObjects[this.object];
    if (!pair) return;
    pair.documentTypes = pair.documentTypes.filter((d) => d !== doc);
    this.toast(this.translate.instant('admin.review.import.removed', { name: this.mappingName(doc) }));
    this.changed.emit();
  }

  async suggestSources(): Promise<void> {
    await this.runSuggest('sources', ['import'], this.currentDocs, 'admin.review.import.suggested');
  }

  async suggestQueries(): Promise<void> {
    await this.runSuggest('queries', ['view'], this.currentDocs, 'admin.review.view.suggested');
  }

  // ---- Add document type ----

  get addOptions(): CatalogDocType[] {
    const added = new Set(this.currentDocs.map((d) => d.documentTypeId));
    const search = this.addSearch.trim().toLowerCase();
    return (this.catalog?.doctypes ?? []).filter((t) => !added.has(t.id) && (!search || t.name.toLowerCase().includes(search)));
  }

  openAdd(): void {
    if (!this.addTpl) return;
    this.addSearch = '';
    this.addSelection = new Set();
    this.addRef = this.dialog.open(this.addTpl, { panelClass: 'satori', width: '420px', maxWidth: '92vw' });
  }

  toggleAdd(id: string, checked: boolean): void {
    if (checked) this.addSelection.add(id);
    else this.addSelection.delete(id);
  }

  async confirmAdd(): Promise<void> {
    const types = (this.catalog?.doctypes ?? []).filter((t) => this.addSelection.has(t.id));
    this.addRef?.close();
    if (!types.length) return;
    const mappings: DocTypeMapping[] = types.map((t) => ({ documentTypeId: t.id, documentTypeName: t.name, keywords: [] }));
    this.addGhosts = types.map((_, i) => i);
    await this.runSuggest('add', ['import', 'view'], mappings, 'admin.review.add.added');
    this.addGhosts = [];
    this.cdr.detectChanges();
  }

  private async runSuggest(kind: Busy, parts: ('import' | 'view')[], docs: DocTypeMapping[], doneKey: string): Promise<void> {
    if (!docs.length || this.busy) return;
    const system = this.system;
    const object = this.object;
    const businessObject = this.draft.businessObjects.find((o) => o.value === object);
    if (!businessObject) return;
    this.busy = kind;
    docs.forEach((d) => this.working.add(d.documentTypeId));
    try {
      const res = await this.admin.suggest({ lob: this.draft.lob, system, businessObject, parts, mappings: docs });
      const solution = (this.draft.solutions[system] ??= { businessObjects: {} });
      const pair = (solution.businessObjects[object] ??= { documentTypes: [] });
      for (const updated of res.mappings) {
        const index = pair.documentTypes.findIndex((d) => d.documentTypeId === updated.documentTypeId);
        if (index >= 0) pair.documentTypes[index] = updated;
        else pair.documentTypes.push(updated);
      }
      pair.documentTypes = [...pair.documentTypes];
      this.toast(this.translate.instant(doneKey, { count: res.mappings.length }), res.errors.length > 0);
      this.changed.emit();
    } catch (e: any) {
      this.toast(e?.message || this.translate.instant('admin.review.suggestError'), true);
    } finally {
      this.busy = '';
      this.working.clear();
      this.cdr.detectChanges();
    }
  }

  private toast(message: string, error = false): void {
    this.snackBar.open(message, this.translate.instant('actions.dismiss'), { panelClass: 'satori', duration: error ? undefined : 4000 });
  }
}
