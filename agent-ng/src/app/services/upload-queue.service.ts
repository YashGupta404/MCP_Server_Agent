import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { BusinessObjectRef } from '../types/integration-profile.model';
import { BffApiService, BffError } from './bff/bff-api.service';
import { ContextDetectorService } from './context-detector.service';
import { DocumentService } from './document.service';

// A document keyword below this is called out for review (advice only; it doesn't block the upload).
export const LOW_KEYWORD_CONFIDENCE = 80;

export type KeywordSource = 'lob' | 'document' | 'manual';
export type ValueOrigin = 'document' | 'page' | 'record' | 'none';
export type UploadStatus = 'queued' | 'reading' | 'ready' | 'uploading' | 'uploaded' | 'failed';

export interface KeywordDef {
  id: string;
  name: string;
  dataType: string;
  required: boolean;
  source: KeywordSource;
  isRecord: boolean;
}

export interface DocTypeOption {
  id: string;
  name: string;
  keywords: KeywordDef[];
}

export interface KeywordField extends KeywordDef {
  value: string;
  aiValue: string;
  confidence: number | null;
  origin: ValueOrigin;
  evidence: string;
  page: number | null;
  // [x1, y1, x2, y2] in KE units: image pixels, or PDF points x 4/3.
  boxes: number[][];
  modified: boolean;
}

// The record a file is for; files stay tied to it even if the user opens another record.
export interface UploadTarget {
  pageUrl: string;
  system: string;
  object: BusinessObjectRef;
  recordId: string;
  lobLabel: string;
}

export interface UploadItem {
  id: string;
  file: File;
  target: UploadTarget;
  pageText: string;
  status: UploadStatus;
  error: string;
  fileKey: string;
  image: { width: number; height: number } | null;
  candidates: DocTypeOption[];
  documentTypeId: string;
  typeConfidence: number | null;
  typeReason: string;
  fields: KeywordField[];
  reviewed: boolean;
  reclassifying: boolean;
}

export interface UploadScore {
  score: number | null;
  low: number;
  filled: number;
  total: number;
}

interface AnalyzeResponse {
  allowed: boolean;
  fileKey: string;
  image: { width: number; height: number } | null;
  candidates: DocTypeOption[];
  documentType: { id: string; name: string; confidence: number; reason: string } | null;
  keywords: Array<KeywordDef & { value: string; confidence: number | null; origin: ValueOrigin; evidence: string; page: number | null; boxes: number[][] }>;
  error: string | null;
  detail: string | null;
}

const PARALLEL_READS = 2;
const PARALLEL_UPLOADS = 3;

// Upload queue of the panel: each file is read by KE and indexed by E2 in the background, reviewed by the user,
// then uploaded with its document type and keyword values.
@Injectable({ providedIn: 'root' })
export class UploadQueueService {
  readonly items: UploadItem[] = [];
  readonly changed = new Subject<void>();
  private reading = 0;

  constructor(
    private readonly bff: BffApiService,
    private readonly context: ContextDetectorService,
    private readonly docs: DocumentService,
  ) {}

  static key(t: UploadTarget): string {
    return `${t.system}|${t.object.value}|${t.recordId}`;
  }

  forTarget(target: UploadTarget | null): UploadItem[] {
    if (!target) return [];
    const key = UploadQueueService.key(target);
    return this.items.filter((i) => UploadQueueService.key(i.target) === key);
  }

  async add(files: File[], target: UploadTarget): Promise<void> {
    if (!files.length) return;
    const page = await this.context.capturePageText().catch(() => null);
    for (const file of files) {
      this.items.push({
        id: crypto.randomUUID(),
        file,
        target: { ...target },
        pageText: page?.text || '',
        status: 'queued',
        error: '',
        fileKey: '',
        image: null,
        candidates: [],
        documentTypeId: '',
        typeConfidence: null,
        typeReason: '',
        fields: [],
        reviewed: false,
        reclassifying: false,
      });
    }
    this.emit();
    this.pump();
  }

  remove(item: UploadItem): void {
    const index = this.items.indexOf(item);
    if (index >= 0) this.items.splice(index, 1);
    this.emit();
  }

  retry(item: UploadItem): void {
    item.status = 'queued';
    item.error = '';
    this.pump();
  }

  // The user picked another document type: E2 runs again for that type on the cached text; values the user
  // typed are kept.
  async changeType(item: UploadItem, typeId: string): Promise<void> {
    if (!typeId || typeId === item.documentTypeId) return;
    const type = item.candidates.find((c) => c.id === typeId);
    if (!type) return;
    item.documentTypeId = typeId;
    item.typeConfidence = null;
    item.typeReason = '';
    item.reviewed = false;
    if (!item.fileKey) {
      item.fields = this.merge(item.fields, this.emptyFields(type, item.target));
      this.emit();
      return;
    }
    item.reclassifying = true;
    this.emit();
    try {
      await this.analyze(item, typeId);
    } finally {
      item.reclassifying = false;
      this.emit();
    }
  }

  score(item: UploadItem): UploadScore {
    const filled = item.fields.filter((f) => f.value.trim());
    const fromDocument = filled.filter((f) => f.source === 'document' && f.confidence !== null);
    const scored = fromDocument.length ? fromDocument : filled.filter((f) => f.source !== 'manual' && !f.isRecord && f.confidence !== null);
    return {
      score: scored.length ? Math.min(...scored.map((f) => f.confidence!)) : null,
      low: fromDocument.filter((f) => f.confidence! < LOW_KEYWORD_CONFIDENCE).length,
      filled: filled.length,
      total: item.fields.length,
    };
  }

  // Translation key per keyword id (plus "documentType") for values that can't be uploaded as they are.
  errors(item: UploadItem): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!item.documentTypeId) errors['documentType'] = 'queue.errors.type';
    for (const f of item.fields) {
      const value = f.value.trim();
      if (f.required && !value) errors[f.id] = 'queue.errors.required';
      else if (value && isNumeric(f.dataType) && !/^-?\d+(\.\d+)?$/.test(value)) errors[f.id] = 'queue.errors.number';
      else if (value && isDate(f.dataType) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) errors[f.id] = 'queue.errors.date';
    }
    return errors;
  }

  canUpload(item: UploadItem): boolean {
    return (item.status === 'ready' || item.status === 'failed') && !item.reclassifying && !Object.keys(this.errors(item)).length;
  }

  // Uploads each file with its document type and keyword values; the record keyword is stamped by UCEB.
  async upload(items: UploadItem[]): Promise<number> {
    const todo = items.filter((i) => this.canUpload(i));
    let uploaded = 0;
    const run = async (item: UploadItem) => {
      item.status = 'uploading';
      item.error = '';
      this.emit();
      try {
        const type = item.candidates.find((c) => c.id === item.documentTypeId);
        const result = await this.docs.upload({
          businessObjectType: item.target.object.value,
          businessObjectId: item.target.recordId,
          ecmContentTypeName: type?.name || '',
          files: [item.file],
          additionalAttributes: item.fields
            .filter((f) => !f.isRecord && f.value.trim())
            .map((f) => ({ name: f.id, value: f.value.trim() })),
        });
        if (result.uploaded.length) {
          item.status = 'uploaded';
          uploaded++;
        } else {
          item.status = 'failed';
          item.error = result.errors.join('; ');
        }
      } catch (e: any) {
        item.status = 'failed';
        item.error = e?.message || '';
      }
      this.emit();
    };
    for (let i = 0; i < todo.length; i += PARALLEL_UPLOADS) {
      await Promise.all(todo.slice(i, i + PARALLEL_UPLOADS).map(run));
    }
    return uploaded;
  }

  private pump(): void {
    while (this.reading < PARALLEL_READS) {
      const next = this.items.find((i) => i.status === 'queued');
      if (!next) return;
      this.reading++;
      next.status = 'reading';
      this.emit();
      void this.analyze(next).finally(() => {
        this.reading--;
        this.pump();
      });
    }
  }

  private async analyze(item: UploadItem, documentTypeId = ''): Promise<void> {
    try {
      let res: AnalyzeResponse;
      try {
        res = await this.post(item, documentTypeId, !item.fileKey);
      } catch (e) {
        // The BFF forgot the text (restart / older than an hour): send the bytes again.
        if (!(e instanceof BffError && e.status === 409)) throw e;
        res = await this.post(item, documentTypeId, true);
      }
      if (!res.allowed) throw new Error('No integration profile for this page.');
      item.fileKey = res.fileKey;
      item.image = res.image;
      item.candidates = res.candidates ?? [];
      const type = res.documentType ? item.candidates.find((c) => c.id === res.documentType!.id) : undefined;
      if (res.documentType && type) {
        item.documentTypeId = type.id;
        item.typeConfidence = res.documentType.confidence;
        item.typeReason = res.documentType.reason;
      } else if (!documentTypeId) {
        item.documentTypeId = '';
        item.typeConfidence = res.error ? null : 0;
      }
      const chosen = item.candidates.find((c) => c.id === item.documentTypeId);
      const fresh = res.keywords?.length
        ? res.keywords.map((k) => ({ ...k, aiValue: k.value, modified: false }))
        : chosen
          ? this.emptyFields(chosen, item.target)
          : [];
      item.fields = this.merge(item.fields, fresh);
      item.error = res.error ? res.detail || res.error : '';
      item.status = 'ready';
    } catch (e: any) {
      const chosen = item.candidates.find((c) => c.id === item.documentTypeId);
      if (documentTypeId && chosen) item.fields = this.merge(item.fields, this.emptyFields(chosen, item.target));
      item.status = item.candidates.length ? 'ready' : 'failed';
      item.error = e?.message || '';
    }
    this.emit();
  }

  private async post(item: UploadItem, documentTypeId: string, withBytes: boolean): Promise<AnalyzeResponse> {
    return this.bff.post<AnalyzeResponse>('/api/upload/analyze', {
      pageUrl: item.target.pageUrl,
      pageText: item.pageText,
      system: item.target.system,
      businessObject: item.target.object.value,
      recordId: item.target.recordId,
      fileName: item.file.name,
      fileKey: withBytes ? undefined : item.fileKey,
      dataBase64: withBytes ? toBase64(await item.file.arrayBuffer()) : undefined,
      documentTypeId: documentTypeId || undefined,
    });
  }

  private emptyFields(type: DocTypeOption, target: UploadTarget): KeywordField[] {
    return type.keywords.map((k) => ({
      ...k,
      value: k.isRecord ? target.recordId : '',
      aiValue: k.isRecord ? target.recordId : '',
      confidence: k.isRecord ? 100 : null,
      origin: k.isRecord ? 'record' : 'none',
      evidence: '',
      page: null,
      boxes: [],
      modified: false,
    }));
  }

  // New fields for the (new) type; a value the user typed for the same keyword wins.
  private merge(old: KeywordField[], fresh: KeywordField[]): KeywordField[] {
    return fresh.map((f) => {
      const prior = old.find((o) => o.id === f.id && o.modified);
      return prior ? { ...f, value: prior.value, modified: true } : f;
    });
  }

  private emit(): void {
    this.changed.next();
  }
}

export function isNumeric(dataType: string): boolean {
  return /currency|numeric|decimal|float|int|number/i.test(dataType);
}

export function isDate(dataType: string): boolean {
  return /date/i.test(dataType);
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(binary);
}
