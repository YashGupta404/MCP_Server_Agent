import { Injectable } from '@angular/core';
import { BusinessObjectRef } from '../types/integration-profile.model';
import { BffApiService } from './bff/bff-api.service';
import { ContextDetectorService } from './context-detector.service';
import { ProfileGateService } from './profile-gate.service';

// Below this the user is asked to check the record E1 found.
export const LOW_RECORD_CONFIDENCE = 80;

export type RecordStatus = 'found' | 'notInProfile' | 'notFound' | 'error';

export interface RecordDetection {
  url: string;
  status: RecordStatus;
  source: 'ai' | 'manual';
  objectType: string;
  object: BusinessObjectRef | null;
  recordId: string;
  confidence: number;
  profileObjects: BusinessObjectRef[];
  error?: string;
}

interface DetectResponse {
  allowed: boolean;
  objectType?: string;
  recordId?: string;
  confidence?: number;
  businessObject?: BusinessObjectRef | null;
  profileObjects?: BusinessObjectRef[];
}

// The record the user works on: found by the E1 agent from the open page (once per URL), or chosen by the user.
@Injectable({ providedIn: 'root' })
export class RecordContextService {
  private readonly cache = new Map<string, RecordDetection>();
  private readonly inFlight = new Map<string, Promise<RecordDetection | null>>();

  constructor(
    private readonly bff: BffApiService,
    private readonly context: ContextDetectorService,
    private readonly gate: ProfileGateService,
  ) {}

  // null when the tab has no web page or the page has no integration profile.
  async detect(force = false): Promise<RecordDetection | null> {
    const tab = await this.context.getActiveTab();
    const url = tab?.url || '';
    if (!/^https?:/i.test(url)) return null;
    if (!force) {
      const known = this.cache.get(url);
      if (known) return known;
      const pending = this.inFlight.get(url);
      if (pending) return pending;
    }
    const run = this.run(url).finally(() => this.inFlight.delete(url));
    this.inFlight.set(url, run);
    return run;
  }

  // The user's choice wins over the AI for this page until they ask the AI again.
  setManual(url: string, object: BusinessObjectRef, recordId: string, profileObjects: BusinessObjectRef[]): RecordDetection {
    const detection: RecordDetection = {
      url,
      status: 'found',
      source: 'manual',
      objectType: object.value,
      object,
      recordId: recordId.trim(),
      confidence: 100,
      profileObjects,
    };
    this.cache.set(url, detection);
    return detection;
  }

  private async run(url: string): Promise<RecordDetection | null> {
    const page = await this.context.captureSettledPageText();
    // The user navigated on while the page was read: the next page-change check detects the new page.
    if (page?.url && page.url !== url) return null;
    try {
      const res = await this.bff.post<DetectResponse>('/api/record/detect', {
        pageUrl: page?.url || url,
        pageTitle: page?.title || '',
        pageText: page?.text || '',
      });
      if (!res.allowed) return null;
      const objectType = res.objectType || '';
      const recordId = res.recordId || '';
      const object = res.businessObject ?? null;
      const detection: RecordDetection = {
        url,
        status: !objectType || !recordId ? 'notFound' : object ? 'found' : 'notInProfile',
        source: 'ai',
        objectType,
        object,
        recordId,
        confidence: res.confidence ?? 0,
        profileObjects: res.profileObjects ?? [],
      };
      // "No record" may only mean the page wasn't rendered yet, so the next page change tries again.
      if (detection.status !== 'notFound') this.cache.set(url, detection);
      return detection;
    } catch (e: any) {
      // The agent failed: the user can still pick the record by hand from the profile's objects.
      const gate = await this.gate.check().catch(() => null);
      return {
        url,
        status: 'error',
        source: 'ai',
        objectType: '',
        object: null,
        recordId: '',
        confidence: 0,
        profileObjects: gate?.state === 'allowed' ? gate.match.profile.businessObjects : [],
        error: e?.message || '',
      };
    }
  }
}
