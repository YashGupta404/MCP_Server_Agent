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
      this.error = e?.message || this.translate.instant('signIn.error');
    } finally {
      this.busy = false;
    }
  }
}
