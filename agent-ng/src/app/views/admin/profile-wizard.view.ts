import { ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, TemplateRef, ViewChild } from '@angular/core';
import { NgForm } from '@angular/forms';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { BffError } from '../../services/bff/bff-api.service';
import { ContextDetectorService } from '../../services/context-detector.service';
import { ProfileAdminService } from '../../services/profile-admin.service';
import { ProfileGateService } from '../../services/profile-gate.service';
import { SystemConfigService } from '../../services/system-config.service';
import {
  BusinessObjectRef,
  IntegrationProfile,
  PrepareEvent,
  PrepareResult,
  SystemCatalog,
  SystemSolution,
} from '../../types/integration-profile.model';
import { SystemConfig } from '../../types/system-config.model';
import { lobLabel } from './lob-label';
import { LobObjectDef, lobObjects } from './lob-objects';
import { ProfileReviewComponent } from './profile-review.component';
import { emptyPairs, pairMappings, pendingReviews, reviewState, SectionKey } from './review-model';

type LoadState = 'loading' | 'loaded' | 'error';
type TenantState = 'idle' | 'loading' | 'loaded' | 'error';
type PrepareState = 'idle' | 'running' | 'finishing' | 'done' | 'error';

interface FeedItem {
  key: string;
  phase: PrepareEvent['phase'];
  status: PrepareEvent['status'];
  text: string;
  confidence?: number;
}

interface SaveIssue {
  message: string;
  section?: SectionKey;
}

interface ObjectOption extends LobObjectDef {
  label: string;
  description: string;
}

function emptyProfile(): IntegrationProfile {
  return {
    id: '',
    name: '',
    lob: '',
    identifier: { hostName: '', pathParam: '', queryParam: '' },
    lobTenantName: '',
    recordIdProperty: '',
    businessObjects: [],
    systems: [],
    defaultSystem: '',
    solutions: {},
    wizard: null,
  };
}

@Component({
  selector: 'agent-profile-wizard',
  templateUrl: './profile-wizard.view.html',
  styleUrls: ['./admin.shared.scss', './profile-wizard.view.scss'],
  standalone: false,
})
export class ProfileWizardView implements OnInit, OnDestroy {
  readonly steps = ['admin.wizard.steps.systems', 'admin.wizard.steps.objects', 'admin.wizard.steps.review'];
  readonly ghosts = [1, 2, 3];
  step = 0;
  reached = 0;
  state: LoadState = 'loading';
  loadError = '';
  isNew = true;
  draft: IntegrationProfile = emptyProfile();
  systems: SystemConfig[] = [];
  errors: string[] = [];

  tenantState: TenantState = 'idle';
  tenantError = '';
  tenantConfidence: number | null = null;
  currentObject = '';

  catalog: ObjectOption[] = [];
  moreValue: string | null = null;

  customLabel = '';
  customValue = '';
  customDescription = '';

  prepareState: PrepareState = 'idle';
  feed: FeedItem[] = [];
  prepareError = '';
  elapsed = 0;
  catalogs: Record<string, SystemCatalog> = {};
  dirty = false;
  saving = false;

  @ViewChild('customDialog') private customTpl?: TemplateRef<unknown>;
  @ViewChild('discardDialog') private discardTpl?: TemplateRef<unknown>;
  @ViewChild('errorBox') private errorBox?: ElementRef<HTMLElement>;
  @ViewChild('feedList') private feedList?: ElementRef<HTMLElement>;
  @ViewChild(ProfileReviewComponent) private review?: ProfileReviewComponent;
  private customRef?: MatDialogRef<unknown>;
  private destroyed = false;
  private preparedKey = '';
  private prepareAbort?: AbortController;
  private timer?: ReturnType<typeof setInterval>;
  private readonly prefetched = new Set<string>();

  constructor(
    private readonly admin: ProfileAdminService,
    private readonly gate: ProfileGateService,
    private readonly systemConfigs: SystemConfigService,
    private readonly context: ContextDetectorService,
    private readonly translate: TranslateService,
    private readonly dialog: MatDialog,
    private readonly snackBar: MatSnackBar,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly cdr: ChangeDetectorRef,
    private readonly zone: NgZone,
  ) {}

  async ngOnInit(): Promise<void> {
    const id = this.route.snapshot.paramMap.get('id');
    this.isNew = !id;
    // One profile per LOB tenant: a page that already has a profile opens that profile (local lookup, no AI).
    if (this.isNew) {
      const existing = await this.gate.check(true).catch(() => null);
      if (existing?.state === 'allowed') {
        this.openExisting(existing.match.profile.id, existing.host);
        return;
      }
    }
    // A1 does not need the system list, so it starts right away instead of after it.
    if (this.isNew) void this.identify();
    try {
      const [systems, profile] = await Promise.all([this.systemConfigs.list(), id ? this.admin.get(id) : Promise.resolve(null)]);
      this.systems = systems.configs;
      if (profile) {
        this.draft = { ...emptyProfile(), ...profile };
        this.tenantState = this.draft.identifier.hostName ? 'loaded' : 'idle';
        this.tenantConfidence = reviewState(this.draft).tenantConfidence ?? null;
        this.reached = 2;
        this.draft.systems.forEach((s) => this.prefetch(s));
      }
      this.refreshCatalog();
      this.state = 'loaded';
    } catch (e: any) {
      this.loadError = e?.message || this.translate.instant('admin.wizard.loadError');
      this.state = 'error';
    }
    this.render();
    void this.detectCurrentObject();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.prepareAbort?.abort();
    clearInterval(this.timer);
  }

  get lobName(): string {
    return lobLabel(this.translate, this.draft.lob);
  }

  get identifierText(): string {
    const id = this.draft.identifier;
    return [id.hostName, id.pathParam, id.queryParam ? `?${id.queryParam}` : ''].filter(Boolean).join(' ');
  }

  // ---- Step 1: tenant (A1) + content systems ----

  async identify(manual = false): Promise<void> {
    if (this.tenantState === 'loading') return;
    this.tenantState = 'loading';
    this.tenantError = '';
    this.render();
    const tab = await this.context.getActiveTab();
    if (!tab?.url || !/^https?:/i.test(tab.url)) {
      this.tenantError = this.translate.instant('admin.wizard.tenant.noPage');
      this.tenantState = 'error';
      this.render();
      return;
    }
    try {
      const t = await this.admin.identifyTenant(tab.url, tab.title);
      this.draft.lob = t.lob;
      this.draft.identifier = { hostName: t.hostName, pathParam: t.pathParam, queryParam: t.queryParam };
      if (this.isNew) {
        const existing = await this.findProfileFor(this.draft.identifier);
        if (existing) {
          this.openExisting(existing, t.hostName);
          return;
        }
      }
      this.draft.lobTenantName = t.tenantName;
      if (!this.draft.name) this.draft.name = t.tenantName;
      this.tenantConfidence = t.confidence;
      reviewState(this.draft).tenantConfidence = t.confidence;
      this.tenantState = 'loaded';
      this.refreshCatalog();
      this.markDirty();
      if (manual) this.toast(this.translate.instant('admin.wizard.tenant.toast', { host: t.hostName }));
    } catch (e: any) {
      this.tenantError = e?.message || this.translate.instant('admin.wizard.tenant.error');
      this.tenantState = 'error';
    }
    this.render();
  }

  isSystemSelected(name: string): boolean {
    return this.draft.systems.includes(name);
  }

  toggleSystem(name: string, checked: boolean): void {
    const systems = this.draft.systems.filter((s) => s !== name);
    if (checked) systems.push(name);
    this.draft.systems = systems;
    if (!systems.includes(this.draft.defaultSystem)) this.draft.defaultSystem = systems[0] ?? '';
    this.errors = [];
    if (checked) this.prefetch(name);
    this.markDirty();
  }

  setDefault(name: string): void {
    if (!this.isSystemSelected(name)) return;
    this.draft.defaultSystem = name;
    this.markDirty();
  }

  // ---- Step 2: business objects ----

  get popular(): ObjectOption[] {
    return this.catalog.filter((o) => o.popular);
  }

  get moreOptions(): ObjectOption[] {
    return this.catalog.filter((o) => !o.popular && !this.isObjectSelected(o.value));
  }

  // Selected objects without a tile: "more" picks and admin-created ones.
  get extraObjects(): BusinessObjectRef[] {
    return this.draft.businessObjects.filter((o) => !this.popular.some((p) => p.value === o.value));
  }

  isObjectSelected(value: string): boolean {
    return this.draft.businessObjects.some((o) => o.value === value);
  }

  toggleObject(option: ObjectOption): void {
    if (this.isObjectSelected(option.value)) this.removeObject(option.value);
    else this.addObject({ label: option.label, value: option.value, custom: false });
  }

  addFromMore(value: string): void {
    const option = this.catalog.find((o) => o.value === value);
    if (option) this.addObject({ label: option.label, value: option.value, custom: false });
    this.moreValue = null;
  }

  removeObject(value: string): void {
    this.draft.businessObjects = this.draft.businessObjects.filter((o) => o.value !== value);
    this.markDirty();
    this.render();
  }

  openCustom(): void {
    if (!this.customTpl) return;
    this.customLabel = '';
    this.customValue = '';
    this.customDescription = '';
    // The panel can lose Angular's zone after Chrome API calls; dialog animations need it to finish promptly.
    this.zone.run(() => {
      this.customRef = this.dialog.open(this.customTpl!, { panelClass: 'satori', width: '400px', maxWidth: '92vw' });
    });
  }

  submitCustom(form: NgForm): void {
    const valueControl = form.controls['value'];
    const value = this.customValue.trim().toLowerCase();
    // The business object type ID must be unique among the selected and the built-in objects.
    if (value && (this.isObjectSelected(value) || this.catalog.some((o) => o.value.toLowerCase() === value)))
      valueControl?.setErrors({ duplicate: true });
    if (form.invalid) {
      form.control.markAllAsTouched();
      return;
    }
    const description = this.customDescription.trim();
    this.zone.run(() => {
      this.addObject({ label: this.customLabel.trim(), value, custom: true, ...(description ? { description } : {}) });
      this.customRef?.close();
    });
  }

  // ---- Navigation ----

  goTo(index: number): void {
    if (index > this.reached || index === this.step || this.saving) return;
    this.step = index;
    this.errors = [];
    if (index === 2) void this.ensurePrepared();
    else this.cancelPrepare();
  }

  back(): void {
    if (this.step === 0) {
      this.leave();
      return;
    }
    this.goTo(this.step - 1);
  }

  next(): void {
    this.errors = this.validate(this.step);
    if (this.errors.length) {
      this.showErrors();
      return;
    }
    this.reached = Math.max(this.reached, this.step + 1);
    this.goTo(this.step + 1);
  }

  // Back to the profile list; asks first when there are unsaved changes.
  leave(): void {
    if (!this.dirty || !this.discardTpl) {
      void this.router.navigate(['/admin']);
      return;
    }
    this.dialog.open(this.discardTpl, { panelClass: 'satori', width: '360px', maxWidth: '90vw' });
  }

  discard(): void {
    this.dirty = false;
    this.dialog.closeAll();
    void this.router.navigate(['/admin']);
  }

  close(): void {
    window.close();
  }

  onReviewChanged(): void {
    this.markDirty();
    this.errors = [];
  }

  // ---- Step 3: AI prepares the configuration (live) ----

  get progress(): number {
    const total = this.feed.length;
    return total ? Math.round((this.feed.filter((f) => f.status !== 'start').length / total) * 100) : 0;
  }

  get progressMode(): 'determinate' | 'indeterminate' {
    return this.feed.some((f) => f.phase !== 'catalog') ? 'determinate' : 'indeterminate';
  }

  get preparingFor(): string {
    return this.draft.businessObjects.map((o) => o.label || o.value).join(', ');
  }

  trackFeed = (_: number, f: FeedItem) => f.key;

  async ensurePrepared(): Promise<void> {
    if (this.prepareState === 'done' && this.preparedKey === this.selectionKey()) return;
    await this.prepare();
  }

  async prepare(): Promise<void> {
    this.cancelPrepare();
    const abort = (this.prepareAbort = new AbortController());
    this.prepareState = 'running';
    this.feed = [];
    this.prepareError = '';
    this.elapsed = 0;
    const started = Date.now();
    this.timer = setInterval(() => {
      this.elapsed = Math.round((Date.now() - started) / 1000);
      this.render();
    }, 1000);
    this.render();

    let result: PrepareResult | undefined;
    let failure = '';
    try {
      await this.admin.prepare(
        {
          lob: this.draft.lob,
          businessObjects: this.draft.businessObjects,
          systems: this.draft.systems,
          solutions: this.keptSolutions(),
        },
        (e) => {
          if (e.phase === 'result') {
            if (e.status === 'done') result = e.result;
            else failure = e.detail || '';
            return;
          }
          this.onPrepareEvent(e);
        },
        abort.signal,
      );
      if (abort.signal.aborted) return;
      if (!result) throw new Error(failure || this.translate.instant('admin.prepare.failed'));
      this.applyResult(result);
      this.preparedKey = this.selectionKey();
      this.feed = [
        ...this.feed,
        { key: 'ready', phase: 'result', status: 'done', text: this.translate.instant('admin.prepare.ready', { seconds: Math.round(result.seconds) }) },
      ];
      this.prepareState = 'finishing';
      this.render();
      this.scrollFeed();
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (!abort.signal.aborted) this.prepareState = 'done';
    } catch (e: any) {
      if (abort.signal.aborted) return;
      this.prepareError = e?.message || this.translate.instant('admin.prepare.failed');
      this.prepareState = 'error';
    } finally {
      clearInterval(this.timer);
      this.render();
    }
  }

  // ---- Save ----

  async save(): Promise<void> {
    if (this.saving || this.prepareState !== 'done') return;
    const issues = this.saveIssues();
    if (issues.length) {
      this.errors = issues.map((i) => i.message);
      this.showErrors();
      const section = issues.find((i) => i.section)?.section;
      if (section) this.review?.focusSection(section);
      return;
    }
    this.saving = true;
    this.errors = [];
    this.render();
    try {
      const res = await this.admin.save(this.draft);
      this.dirty = false;
      const applied = Object.values(res.profile.applied ?? {});
      const failed = applied.filter((a) => !a.ok && !a.pending).length;
      this.toast(
        failed
          ? this.translate.instant('admin.save.partial', { failed, total: applied.length })
          : this.translate.instant('admin.save.done', { name: res.profile.name, count: applied.length }),
        failed > 0,
      );
      await this.router.navigate(['/admin']);
    } catch (e: any) {
      const serverErrors = e instanceof BffError && Array.isArray(e.data?.errors) ? e.data.errors.map((x: any) => x.message as string) : [];
      this.errors = serverErrors.length ? serverErrors : [e?.message || this.translate.instant('admin.save.error')];
      this.showErrors();
    } finally {
      this.saving = false;
      this.render();
    }
  }

  private saveIssues(): SaveIssue[] {
    const p = this.draft;
    const issues: SaveIssue[] = [];
    const t = (key: string, params?: object) => this.translate.instant(key, params);
    if (!p.name.trim()) issues.push({ message: t('admin.review.tenant.nameRequired'), section: 'tenant' });
    if (!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(p.identifier.hostName.trim()))
      issues.push({ message: t('admin.review.tenant.hostPattern'), section: 'tenant' });
    for (const gap of emptyPairs(p)) {
      const object = p.businessObjects.find((o) => o.value === gap.object)?.label || gap.object;
      issues.push({ message: t('admin.save.missingDocs', { object, system: gap.system }), section: 'import' });
    }
    for (const s of pendingReviews(p)) {
      issues.push({
        message: t('admin.save.reviewRequired', { section: t(`admin.review.sections.${s.key}.title`), value: s.confidence }),
        section: s.key,
      });
    }
    return issues;
  }

  private onPrepareEvent(e: PrepareEvent): void {
    const key = [e.phase, e.system, e.businessObject, e.documentType].join('|');
    const text = this.translate.instant(`admin.prepare.${e.phase}.${e.status}`, {
      system: e.system,
      object: e.objectLabel || e.businessObject,
      doc: e.documentType,
      name: e.name,
      count: e.count,
      detail: e.detail,
    });
    const item: FeedItem = { key, phase: e.phase, status: e.status, text, confidence: e.status === 'done' ? e.confidence : undefined };
    const index = this.feed.findIndex((f) => f.key === key);
    this.feed = index >= 0 ? this.feed.map((f, i) => (i === index ? item : f)) : [...this.feed, item];
    this.render();
    this.scrollFeed();
  }

  private applyResult(result: PrepareResult): void {
    for (const system of this.draft.systems) {
      const incoming = result.solutions[system];
      if (!incoming) continue;
      const target = (this.draft.solutions[system] ??= { businessObjects: {} });
      Object.assign(target.businessObjects, incoming.businessObjects);
    }
    this.catalogs = { ...this.catalogs, ...result.catalogs };
    this.markDirty();
  }

  // Pairs that already have document types are sent back so the BFF keeps them (only new pairs run the agents).
  private keptSolutions(): Record<string, SystemSolution> {
    const kept: Record<string, SystemSolution> = {};
    for (const system of this.draft.systems) {
      const businessObjects: SystemSolution['businessObjects'] = {};
      for (const o of this.draft.businessObjects) {
        const docs = pairMappings(this.draft, system, o.value);
        if (docs.length) businessObjects[o.value] = { documentTypes: docs };
      }
      kept[system] = { businessObjects };
    }
    return kept;
  }

  private selectionKey(): string {
    return JSON.stringify([[...this.draft.systems].sort(), this.draft.businessObjects.map((o) => o.value).sort()]);
  }

  private cancelPrepare(): void {
    if (this.prepareState === 'running' || this.prepareState === 'finishing') {
      this.prepareAbort?.abort();
      clearInterval(this.timer);
      this.prepareState = 'idle';
    }
  }

  private prefetch(system: string): void {
    if (this.prefetched.has(system)) return;
    this.prefetched.add(system);
    this.admin.catalog(system).catch(() => this.prefetched.delete(system));
  }

  private markDirty(): void {
    this.dirty = true;
  }

  private async findProfileFor(id: IntegrationProfile['identifier']): Promise<string | null> {
    const same = (a: string, b: string) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
    const profiles = await this.admin.list().catch(() => [] as IntegrationProfile[]);
    const match = profiles.find(
      (p) => same(p.identifier.hostName, id.hostName) && same(p.identifier.pathParam, id.pathParam) && same(p.identifier.queryParam, id.queryParam),
    );
    return match?.id ?? null;
  }

  private openExisting(profileId: string, host: string): void {
    this.toast(this.translate.instant('admin.wizard.existing', { host }));
    void this.router.navigate(['/admin', profileId], { replaceUrl: true });
  }

  private showErrors(): void {
    this.render();
    this.errorBox?.nativeElement.focus();
  }

  private scrollFeed(): void {
    requestAnimationFrame(() => {
      const el = this.feedList?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  private toast(message: string, error = false): void {
    this.snackBar.open(message, this.translate.instant('actions.dismiss'), { panelClass: 'satori', duration: error ? undefined : 4000 });
  }

  private validate(step: number): string[] {
    const errors: string[] = [];
    if (step === 0) {
      if (!this.draft.systems.length) errors.push('admin.wizard.systems.required');
      else if (!this.draft.systems.includes(this.draft.defaultSystem)) errors.push('admin.wizard.systems.defaultRequired');
    }
    if (step === 1 && !this.draft.businessObjects.length) errors.push('admin.wizard.objects.required');
    return errors.map((key) => this.translate.instant(key));
  }

  private addObject(object: BusinessObjectRef): void {
    if (this.isObjectSelected(object.value)) return;
    this.draft.businessObjects = [...this.draft.businessObjects, object];
    this.errors = [];
    this.markDirty();
    this.render();
  }

  private refreshCatalog(): void {
    const lob = (this.draft.lob || '').toLowerCase();
    this.catalog = lobObjects(lob).map((def) => ({
      ...def,
      label: this.translate.instant(`admin.catalog.${lob}.${def.value}.label`),
      description: this.translate.instant(`admin.catalog.${lob}.${def.value}.description`),
    }));
  }

  private async detectCurrentObject(): Promise<void> {
    try {
      const ctx = await this.context.getActiveContext();
      this.currentObject = (ctx?.businessObjectType || '').toLowerCase();
      this.render();
    } catch {
      /* no record on the page: no suggestion */
    }
  }

  // Chrome API / fetch continuations can land outside Angular's zone.
  private render(): void {
    if (!this.destroyed) this.cdr.detectChanges();
  }
}
