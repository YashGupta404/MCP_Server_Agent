import { Injectable } from '@angular/core';
import { BusinessObjectRef, TenantIdentifier } from '../types/integration-profile.model';
import { BffApiService } from './bff/bff-api.service';
import { ContextDetectorService } from './context-detector.service';

export interface MatchedProfile {
  id: string;
  name: string;
  lob: string;
  identifier: TenantIdentifier;
  businessObjects: BusinessObjectRef[];
  systems: string[];
  defaultSystem: string;
}

export interface ProfileMatch {
  allowed: boolean;
  reason?: string | null;
  profile?: MatchedProfile | null;
}

export type GateResult =
  | { state: 'noPage' }
  | { state: 'blocked'; url: string; host: string; match: ProfileMatch }
  | { state: 'allowed'; url: string; host: string; match: ProfileMatch & { profile: MatchedProfile } };

const CACHE_MS = 60_000;

// End-user gate: the current tab must match a stored integration profile (POST /api/profiles/match, no AI).
@Injectable({ providedIn: 'root' })
export class ProfileGateService {
  private readonly cache = new Map<string, { at: number; result: GateResult }>();

  constructor(
    private readonly bff: BffApiService,
    private readonly context: ContextDetectorService,
  ) {}

  async check(force = false): Promise<GateResult> {
    const tab = await this.context.getActiveTab();
    let url: URL;
    try {
      url = new URL(tab?.url || '');
    } catch {
      return { state: 'noPage' };
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { state: 'noPage' };

    const key = url.origin + url.pathname + url.search;
    const cached = this.cache.get(key);
    if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached.result;

    const match = await this.bff.post<ProfileMatch>('/api/profiles/match', { pageUrl: url.href, pageTitle: tab?.title || '' });
    const result: GateResult =
      match.allowed && match.profile
        ? { state: 'allowed', url: url.href, host: url.hostname, match: { ...match, profile: match.profile } }
        : { state: 'blocked', url: url.href, host: url.hostname, match };
    this.cache.set(key, { at: Date.now(), result });
    return result;
  }

  // Profiles changed (admin saved or deleted one): forget earlier answers.
  clear(): void {
    this.cache.clear();
  }
}
