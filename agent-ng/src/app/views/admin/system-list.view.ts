import { ChangeDetectorRef, Component, OnInit, TemplateRef, ViewChild } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { BffError } from '../../services/bff/bff-api.service';
import { SystemConfigService } from '../../services/system-config.service';
import { SystemConfig } from '../../types/system-config.model';
import { isVirtualSystem, systemTypeKey } from './system-type';

type ViewState = 'loading' | 'loaded' | 'empty' | 'error';

@Component({
  selector: 'agent-system-list',
  templateUrl: './system-list.view.html',
  styleUrls: ['./admin.shared.scss', './profile-list.view.scss', './system-list.view.scss'],
  standalone: false,
})
export class SystemListView implements OnInit {
  state: ViewState = 'loading';
  error = '';
  systems: SystemConfig[] = [];
  query = '';
  readonly ghosts = [1, 2, 3];

  deleteTarget: SystemConfig | null = null;
  deleting = false;
  deleteError = '';
  @ViewChild('deleteDialog') private deleteDialogTpl?: TemplateRef<unknown>;
  private deleteRef?: MatDialogRef<unknown>;

  readonly typeKey = systemTypeKey;
  readonly isVirtual = isVirtualSystem;

  constructor(
    private readonly systemConfigs: SystemConfigService,
    private readonly translate: TranslateService,
    private readonly dialog: MatDialog,
    private readonly snackBar: MatSnackBar,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    void this.load();
  }

  get onlyVirtual(): boolean {
    return this.systems.length > 0 && this.systems.every((s) => isVirtualSystem(s));
  }

  get filtered(): SystemConfig[] {
    const q = this.query.trim().toLowerCase();
    if (!q) return this.systems;
    return this.systems.filter((s) => `${s.friendlyName} ${s.systemType} ${s.description ?? ''}`.toLowerCase().includes(q));
  }

  async load(): Promise<void> {
    this.state = 'loading';
    this.error = '';
    try {
      const { configs } = await this.systemConfigs.list();
      this.systems = [...configs].sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault) || a.friendlyName.localeCompare(b.friendlyName));
      this.state = this.systems.length ? 'loaded' : 'empty';
    } catch (e: any) {
      this.error = e?.message || this.translate.instant('admin.systemConfigs.loadError');
      this.state = 'error';
    }
    this.cdr.detectChanges();
  }

  canDelete(s: SystemConfig): boolean {
    return !!s.systemConfigId && !isVirtualSystem(s) && s.systemType.toUpperCase() !== 'CIC';
  }

  askDelete(s: SystemConfig): void {
    if (!this.deleteDialogTpl) return;
    this.deleteTarget = s;
    this.deleteError = '';
    this.deleteRef = this.dialog.open(this.deleteDialogTpl, { panelClass: 'satori', width: '360px', maxWidth: '90vw' });
  }

  cancelDelete(): void {
    this.deleteRef?.close();
    this.deleteTarget = null;
  }

  async confirmDelete(): Promise<void> {
    const target = this.deleteTarget;
    if (!target?.systemConfigId || this.deleting) return;
    this.deleting = true;
    this.deleteError = '';
    try {
      await this.systemConfigs.remove(target.systemType, target.systemConfigId);
      this.deleteRef?.close();
      this.deleteTarget = null;
      this.snackBar.open(
        this.translate.instant('admin.systemConfigs.deleted', { name: target.friendlyName }),
        this.translate.instant('actions.dismiss'),
        { panelClass: 'satori', duration: 4000 },
      );
      await this.load();
    } catch (e: any) {
      this.deleteError =
        e instanceof BffError && e.status === 403
          ? this.translate.instant('admin.systemConfigs.form.forbidden', { type: target.systemType, perm: target.systemType.toLowerCase() })
          : e?.message || this.translate.instant('admin.systemConfigs.deleteError');
    } finally {
      this.deleting = false;
      this.cdr.detectChanges();
    }
  }

  close(): void {
    window.close();
  }
}
