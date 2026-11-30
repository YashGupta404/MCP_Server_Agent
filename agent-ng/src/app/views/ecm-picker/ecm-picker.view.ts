import { ChangeDetectorRef, Component, NgZone, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { SatTagCategory } from '@hylandsoftware/satori-ui/tag';
import { BffApiService } from '../../services/bff/bff-api.service';
import { ContextDetectorService } from '../../services/context-detector.service';
import { ProfileGateService } from '../../services/profile-gate.service';
import { SystemConfigService } from '../../services/system-config.service';
import { SystemConfig } from '../../types/system-config.model';

// checking -> connecting (profile found: its default system is entered) | blocked (no profile) | noPage | error.
// ready is only shown when none of the profile's systems is available.
type GateView = 'checking' | 'connecting' | 'ready' | 'blocked' | 'noPage' | 'error';

@Component({
  selector: 'agent-ecm-picker',
  templateUrl: './ecm-picker.view.html',
  styleUrls: ['./ecm-picker.view.scss'],
  standalone: false,
})
export class EcmPickerView implements OnInit, OnDestroy {
  profileInitials = '--';
  gate: GateView = 'checking';
  error = '';
  configs: SystemConfig[] = [];
  missing: string[] = [];
  active = '';
  selecting = '';
  connected = '';
  profileName = '';
  host = '';

  readonly skeletons = [1, 2, 3];
  private resume = false;
  private lastUrl = '';
  private unsub?: () => void;
  private recheckTimer?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  constructor(
    private readonly bff: BffApiService,
    private readonly systems: SystemConfigService,
    private readonly profiles: ProfileGateService,
    private readonly context: ContextDetectorService,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly translate: TranslateService,
    private readonly zone: NgZone,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  async ngOnInit(): Promise<void> {
    this.resume = this.route.snapshot.queryParamMap.get('resume') === '1';
    void this.loadProfile();
    // Re-check when the user switches tabs or navigates, so the gate follows the page.
    this.unsub = this.context.onChange(() => this.zone.run(() => this.scheduleRecheck()));
    await this.evaluate();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.unsub?.();
    clearTimeout(this.recheckTimer);
  }

  // quiet: keep the current screen while re-checking (same app, another record).
  async evaluate(force = false, quiet = false): Promise<void> {
    if (!quiet) {
      this.gate = 'checking';
      this.render();
    }
    this.error = '';
    try {
      const gate = await this.profiles.check(force);
      if (gate.state === 'noPage') {
        this.lastUrl = '';
        this.gate = 'noPage';
        return;
      }
      this.lastUrl = gate.url;
      this.host = gate.host;
      if (gate.state === 'blocked') {
        this.gate = 'blocked';
        return;
      }
      const profile = gate.match.profile;
      const list = await this.systems.list();
      const byName = new Map(list.configs.map((c) => [c.friendlyName, c] as const));
      this.profileName = profile.name;
      this.active = list.active;
      this.configs = profile.systems
        .filter((s) => byName.has(s))
        .map((s) => ({ ...byName.get(s)!, isDefault: s === profile.defaultSystem }))
        .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault));
      this.missing = profile.systems.filter((s) => !byName.has(s));
      // Enter directly: the system already in use when coming back to an allowed page, otherwise the default.
      const target =
        this.resume && this.configs.some((c) => c.friendlyName === this.active)
          ? this.active
          : (this.configs.find((c) => c.isDefault) ?? this.configs[0])?.friendlyName;
      this.resume = false;
      if (target) {
        await this.enter(target);
        return;
      }
      this.gate = 'ready';
    } catch (e: any) {
      this.error = e?.message || this.translate.instant('ecm.loadError');
      this.gate = 'error';
    } finally {
      this.render();
    }
  }

  private async enter(system: string): Promise<void> {
    this.gate = 'connecting';
    this.selecting = system;
    this.render();
    try {
      if (this.active !== system) this.active = await this.systems.setActive(system);
      this.connected = this.active;
      await this.router.navigate(['/documents']);
    } finally {
      this.selecting = '';
    }
  }

  private async loadProfile(): Promise<void> {
    try {
      const profile = await this.bff.getProfile();
      this.profileInitials = profile.initials || '--';
      this.render();
    } catch {
      /* non-fatal */
    }
  }

  async choose(c: SystemConfig): Promise<void> {
    if (this.selecting) return;
    this.selecting = c.friendlyName;
    this.error = '';
    try {
      this.active = await this.systems.setActive(c.friendlyName);
      this.connected = this.active;
      this.router.navigate(['/documents']);
    } catch (e: any) {
      this.error = e?.message || this.translate.instant('ecm.connectError');
    } finally {
      this.selecting = '';
    }
  }

  badgeCategory(systemType: string): SatTagCategory {
    const t = (systemType || '').toLowerCase();
    if (t.includes('onbase')) return 'blue';
    if (t.includes('cic')) return 'green';
    if (t.includes('nuxeo')) return 'teal';
    return 'gray';
  }

  close(): void {
    window.close();
  }

  private scheduleRecheck(): void {
    clearTimeout(this.recheckTimer);
    this.recheckTimer = setTimeout(async () => {
      const tab = await this.context.getActiveTab();
      const url = tab?.url || '';
      if (url === this.lastUrl || this.selecting) return;
      const sameHost = !!this.host && this.hostOf(url) === this.host;
      await this.evaluate(false, sameHost && this.gate === 'ready');
    }, 400);
  }

  private hostOf(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  // chrome.* / fetch continuations can land outside Angular's zone.
  private render(): void {
    if (!this.destroyed) this.zone.run(() => this.cdr.detectChanges());
  }
}
