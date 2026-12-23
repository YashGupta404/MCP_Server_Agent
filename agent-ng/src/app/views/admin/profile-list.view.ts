import { ChangeDetectorRef, Component, OnDestroy, OnInit, TemplateRef, ViewChild } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { SatTagStatus } from '@hylandsoftware/satori-ui/tag';
import { ProfileAdminService } from '../../services/profile-admin.service';
import { IntegrationProfile } from '../../types/integration-profile.model';
import { lobLabel } from './lob-label';

type ViewState = 'loading' | 'loaded' | 'empty' | 'error';

@Component({
  selector: 'agent-profile-list',
  templateUrl: './profile-list.view.html',
  styleUrls: ['./admin.shared.scss', './profile-list.view.scss'],
  standalone: false,
})
export class ProfileListView implements OnInit, OnDestroy {
  state: ViewState = 'loading';
  error = '';
  profiles: IntegrationProfile[] = [];
  readonly ghosts = [1, 2, 3];
  private pollTimer?: ReturnType<typeof setTimeout>;

  deleteTarget: IntegrationProfile | null = null;
  deleting = false;
  deleteError = '';
  @ViewChild('deleteDialog') private deleteDialogTpl?: TemplateRef<unknown>;
  private deleteRef?: MatDialogRef<unknown>;

  constructor(
    private readonly admin: ProfileAdminService,
    private readonly translate: TranslateService,
    private readonly dialog: MatDialog,
    private readonly snackBar: MatSnackBar,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    void this.load();
  }

  ngOnDestroy(): void {
    clearTimeout(this.pollTimer);
  }

  // quiet: refresh in place (no ghost cards) while a profile is still being written to UCEB.
  async load(quiet = false): Promise<void> {
    clearTimeout(this.pollTimer);
    if (!quiet) this.state = 'loading';
    this.error = '';
    try {
      this.profiles = await this.admin.list();
      this.state = this.profiles.length ? 'loaded' : 'empty';
      if (this.profiles.some((p) => Object.values(p.applied ?? {}).some((r) => r.pending)))
        this.pollTimer = setTimeout(() => void this.load(true), 3000);
    } catch (e: any) {
      this.error = e?.message || this.translate.instant('admin.profiles.loadError');
      this.state = 'error';
    }
    this.cdr.detectChanges();
  }

  lobName(lob: string): string {
    return lobLabel(this.translate, lob);
  }

  trackById(_: number, p: IntegrationProfile): string {
    return p.id;
  }

  identifier(p: IntegrationProfile): string {
    const id = p.identifier;
    return [id.hostName, id.pathParam, id.queryParam ? `?${id.queryParam}` : ''].filter(Boolean).join(' ');
  }

  objects(p: IntegrationProfile): string {
    return p.businessObjects.map((o) => o.label || o.value).join(', ');
  }

  applyStatus(p: IntegrationProfile): { status: SatTagStatus; key: string } {
    const results = Object.values(p.applied ?? {});
    if (!results.length) return { status: 'neutral', key: 'admin.profiles.status.notApplied' };
    if (results.some((r) => r.pending)) return { status: 'info', key: 'admin.profiles.status.applying' };
    return results.every((r) => r.ok)
      ? { status: 'success', key: 'admin.profiles.status.applied' }
      : { status: 'warning', key: 'admin.profiles.status.failed' };
  }

  askDelete(p: IntegrationProfile): void {
    if (!this.deleteDialogTpl) return;
    this.deleteTarget = p;
    this.deleteError = '';
    this.deleteRef = this.dialog.open(this.deleteDialogTpl, { panelClass: 'satori', width: '360px', maxWidth: '90vw' });
  }

  cancelDelete(): void {
    this.deleteRef?.close();
    this.deleteTarget = null;
  }

  async confirmDelete(): Promise<void> {
    const target = this.deleteTarget;
    if (!target || this.deleting) return;
    this.deleting = true;
    this.deleteError = '';
    try {
      await this.admin.remove(target.id);
      this.deleteRef?.close();
      this.deleteTarget = null;
      this.snackBar.open(this.translate.instant('admin.profiles.deleted', { name: target.name }), this.translate.instant('actions.dismiss'), {
        panelClass: 'satori',
        duration: 4000,
      });
      await this.load();
    } catch (e: any) {
      this.deleteError = e?.message || this.translate.instant('admin.profiles.deleteError');
    } finally {
      this.deleting = false;
      this.cdr.detectChanges();
    }
  }

  close(): void {
    window.close();
  }
}
