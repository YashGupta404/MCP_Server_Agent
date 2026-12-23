import { ChangeDetectorRef, Component, OnInit, ViewChild } from '@angular/core';
import { NgForm } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { BffError } from '../../services/bff/bff-api.service';
import { SystemConfigService } from '../../services/system-config.service';
import { SYSTEM_TYPES, SystemConfigDetail } from '../../types/system-config.model';
import { isVirtualSystem, systemTypeKey } from './system-type';

type ViewState = 'loading' | 'loaded' | 'error';

const SERVER_CODES = ['required', 'pattern', 'guid', 'url', 'defaultMustBeActive'];

@Component({
  selector: 'agent-system-form',
  templateUrl: './system-form.view.html',
  styleUrls: ['./admin.shared.scss', './system-form.view.scss'],
  standalone: false,
})
export class SystemFormView implements OnInit {
  state: ViewState = 'loading';
  loadError = '';
  isNew = true;
  firstSystem = false;
  saving = false;
  saveError = '';
  serverErrors: Record<string, string> = {};
  draft: SystemConfigDetail = { friendlyName: '', description: '', systemType: '', active: true, default: false, baseUrl: '', systemIntegrationId: '' };
  types: string[] = [...SYSTEM_TYPES];
  private wasDefault = false;

  readonly typeKey = systemTypeKey;
  readonly guidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

  @ViewChild('form') private form?: NgForm;

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly systemConfigs: SystemConfigService,
    private readonly translate: TranslateService,
    private readonly snackBar: MatSnackBar,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    void this.load();
  }

  get isCfs(): boolean {
    return !!this.draft.systemType && this.draft.systemType.toUpperCase() !== 'CIC';
  }

  async load(): Promise<void> {
    const type = this.route.snapshot.paramMap.get('type');
    const id = this.route.snapshot.paramMap.get('id');
    this.isNew = !type || !id;
    this.state = 'loading';
    this.loadError = '';
    try {
      if (this.isNew) {
        const { configs } = await this.systemConfigs.list();
        this.firstSystem = configs.every((c) => isVirtualSystem(c));
      } else {
        this.draft = await this.systemConfigs.get(type!, id!);
        this.wasDefault = this.draft.default;
        if (!this.types.includes(this.draft.systemType)) this.types = [...this.types, this.draft.systemType];
      }
      this.state = 'loaded';
    } catch (e: any) {
      this.loadError =
        e instanceof BffError && e.status === 403
          ? this.translate.instant('admin.systemConfigs.form.forbidden', { type, perm: type?.toLowerCase() })
          : e?.message || this.translate.instant('admin.systemConfigs.form.loadError');
      this.state = 'error';
    }
    this.cdr.detectChanges();
  }

  onDefaultChange(value: boolean): void {
    if (value) this.draft.active = true;
  }

  /** Turning off the default makes CIC the default again (UCEB rule). */
  get losesDefault(): boolean {
    return this.wasDefault && !this.draft.default;
  }

  clearServerError(field: string): void {
    delete this.serverErrors[field];
  }

  async save(): Promise<void> {
    if (!this.form || this.saving) return;
    this.form.form.markAllAsTouched();
    if (this.form.invalid) return;

    this.saving = true;
    this.saveError = '';
    this.serverErrors = {};
    const body: SystemConfigDetail = {
      ...this.draft,
      friendlyName: this.draft.friendlyName.trim(),
      description: (this.draft.description ?? '').trim(),
      baseUrl: this.isCfs ? (this.draft.baseUrl ?? '').trim() : '',
      systemIntegrationId: this.isCfs ? (this.draft.systemIntegrationId ?? '').trim() : '',
    };
    try {
      if (this.isNew) await this.systemConfigs.create(body);
      else await this.systemConfigs.update(body);
      this.snackBar.open(
        this.translate.instant('admin.systemConfigs.form.saved', { name: body.friendlyName }),
        this.translate.instant('actions.dismiss'),
        { panelClass: 'satori', duration: 4000 },
      );
      await this.router.navigate(['/admin/systems']);
    } catch (e: any) {
      this.applyServerErrors(e);
    } finally {
      this.saving = false;
      this.cdr.detectChanges();
    }
  }

  private applyServerErrors(e: any): void {
    const fields: Record<string, string> = e instanceof BffError && e.data?.fields ? { ...e.data.fields } : {};
    if (e instanceof BffError && e.status === 409) fields['friendlyName'] = 'taken';
    for (const [field, value] of Object.entries(fields)) {
      const message = [...SERVER_CODES, 'taken'].includes(value)
        ? this.translate.instant(`admin.systemConfigs.form.errors.${field}.${value}`)
        : value;
      this.serverErrors[field] = message;
      this.form?.controls[field]?.setErrors({ server: true });
      this.form?.controls[field]?.markAsTouched();
    }
    if (!Object.keys(fields).length || (e instanceof BffError && e.status === 403)) {
      this.saveError =
        e instanceof BffError && e.status === 403
          ? this.translate.instant('admin.systemConfigs.form.forbidden', { type: this.draft.systemType, perm: this.draft.systemType.toLowerCase() })
          : e?.message || this.translate.instant('admin.systemConfigs.form.saveError');
    }
  }

  close(): void {
    window.close();
  }
}
