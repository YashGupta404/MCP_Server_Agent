import { Component, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { AgentAuthService } from '../../services/auth/agent-auth.service';
import { ProfileGateService } from '../../services/profile-gate.service';
import { SystemConfigService } from '../../services/system-config.service';

@Component({
  selector: 'agent-sign-in',
  templateUrl: './sign-in.view.html',
  styleUrls: ['./sign-in.view.scss'],
  standalone: false,
})
export class SignInView implements OnInit {
  busy = false;
  error = '';

  constructor(
    private readonly auth: AgentAuthService,
    private readonly systems: SystemConfigService,
    private readonly gate: ProfileGateService,
    private readonly router: Router,
    private readonly translate: TranslateService,
  ) {}

  async ngOnInit(): Promise<void> {
    // Panel reopened while already signed in -> skip straight to the content-system picker.
    if (!(await this.auth.getSession())) return;
    // Dev loop: re-apply the remembered system and go straight to the documents view, but only when the
    // current page's integration profile still offers that system.
    const remembered = await this.systems.rememberedSystem();
    if (remembered) {
      const gate = await this.gate.check().catch(() => null);
      if (gate?.state === 'allowed' && gate.match.profile.systems.includes(remembered) && (await this.systems.restoreRemembered())) {
        this.router.navigate(['/documents']);
        return;
      }
    }
    this.router.navigate(['/systems']);
  }

  async signIn(): Promise<void> {
    this.error = '';
    this.busy = true;
    try {
      await this.auth.login();
      this.router.navigate(['/systems']);
    } catch (e: any) {
      this.error = this.signInError(e?.message || '');
    } finally {
      this.busy = false;
    }
  }

  private signInError(message: string): string {
    const t = (key: string, params?: object) => this.translate.instant(`signIn.${key}`, params);
    if (message.startsWith('server_unreachable:')) return t('serverUnreachable', { url: message.slice(19).trim() });
    if (/did not approve|cancel/i.test(message)) return t('cancelled');
    if (/access_denied|unauthorized|not authori[sz]ed/i.test(message)) return t('denied');
    if (/could not be loaded/i.test(message)) return t('unreachable');
    return message || t('error');
  }
}
