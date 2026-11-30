import { Injectable } from '@angular/core';
import {
  BusinessObjectRef,
  DocTypeMapping,
  IntegrationProfile,
  PrepareEvent,
  SaveProfileResponse,
  SystemCatalog,
  SystemSolution,
  TenantResult,
} from '../types/integration-profile.model';
import { BffApiService } from './bff/bff-api.service';
import { ProfileGateService } from './profile-gate.service';

export interface PrepareRequest {
  lob: string;
  businessObjects: BusinessObjectRef[];
  systems: string[];
  solutions: Record<string, SystemSolution>;
}

export interface SuggestRequest {
  lob: string;
  system: string;
  businessObject: BusinessObjectRef;
  parts: ('import' | 'view')[];
  mappings: DocTypeMapping[];
}

// Admin calls for integration profiles (BFF /api/admin/*). Profiles are stored by the BFF.
@Injectable({ providedIn: 'root' })
export class ProfileAdminService {
  constructor(
    private readonly bff: BffApiService,
    private readonly gate: ProfileGateService,
  ) {}

  list(): Promise<IntegrationProfile[]> {
    return this.bff.get<IntegrationProfile[]>('/api/admin/profiles');
  }

  get(id: string): Promise<IntegrationProfile> {
    return this.bff.get<IntegrationProfile>(`/api/admin/profiles/${encodeURIComponent(id)}`);
  }

  async remove(id: string): Promise<unknown> {
    const result = await this.bff.delete(`/api/admin/profiles/${encodeURIComponent(id)}`);
    this.gate.clear();
    return result;
  }

  async save(profile: IntegrationProfile): Promise<SaveProfileResponse> {
    const result = await this.bff.post<SaveProfileResponse>('/api/admin/profiles', profile);
    this.gate.clear();
    return result;
  }

  identifyTenant(pageUrl: string, pageTitle: string): Promise<TenantResult> {
    return this.bff.post<TenantResult>('/api/admin/tenant/identify', { pageUrl, pageTitle });
  }

  // Warms the BFF catalog cache (OnBase catalog reads are slow) while the admin is still choosing.
  catalog(system: string): Promise<SystemCatalog> {
    return this.bff.post<SystemCatalog>('/api/admin/catalog', { system });
  }

  prepare(request: PrepareRequest, onEvent: (e: PrepareEvent) => void, signal?: AbortSignal): Promise<void> {
    return this.bff.stream('/api/admin/prepare/stream', request, onEvent, signal);
  }

  suggest(request: SuggestRequest): Promise<{ mappings: DocTypeMapping[]; errors: string[] }> {
    return this.bff.post('/api/admin/mapping/suggest', request);
  }
}
