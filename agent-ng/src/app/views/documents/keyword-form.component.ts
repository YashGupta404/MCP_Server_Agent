import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ErrorStateMatcher } from '@angular/material/core';
import { TranslateService } from '@ngx-translate/core';
import { KeywordField, LOW_KEYWORD_CONFIDENCE, UploadItem, UploadQueueService, isNumeric } from '../../services/upload-queue.service';

// Document type + keyword values of one upload; used in the tile's keyword panel and in human review.
@Component({
  selector: 'agent-keyword-form',
  templateUrl: './keyword-form.component.html',
  styleUrl: './keyword-form.component.scss',
  standalone: false,
})
export class KeywordFormComponent {
  @Input({ required: true }) item!: UploadItem;
  @Input() activeId = '';
  @Output() readonly focused = new EventEmitter<KeywordField>();

  private readonly matchers = new Map<string, ErrorStateMatcher>();

  constructor(
    readonly queue: UploadQueueService,
    private readonly translate: TranslateService,
  ) {}

  get readOnly(): boolean {
    return this.item.status === 'uploading' || this.item.status === 'uploaded';
  }

  get errors(): Record<string, string> {
    return this.queue.errors(this.item);
  }

  // mat-error follows the queue's checks (required, number, date) rather than form validators.
  matcher(id: string): ErrorStateMatcher {
    let matcher = this.matchers.get(id);
    if (!matcher) {
      matcher = { isErrorState: () => !!this.queue.errors(this.item)[id] };
      this.matchers.set(id, matcher);
    }
    return matcher;
  }

  onType(typeId: string): void {
    void this.queue.changeType(this.item, typeId);
  }

  onValue(field: KeywordField, value: string): void {
    field.value = value;
    field.modified = value.trim() !== field.aiValue.trim();
    this.item.reviewed = false;
    this.queue.changed.next();
  }

  isLow(field: KeywordField): boolean {
    return !field.modified && !field.isRecord && !!field.value.trim() && field.confidence !== null && field.confidence < LOW_KEYWORD_CONFIDENCE;
  }

  numeric(field: KeywordField): boolean {
    return isNumeric(field.dataType);
  }

  sourceLabel(field: KeywordField): string {
    return field.source === 'lob' ? this.item.target.lobLabel : this.translate.instant(`queue.source.${field.source}`);
  }

  hint(field: KeywordField): string {
    const lob = this.item.target.lobLabel;
    if (field.isRecord) return this.translate.instant('queue.keyword.record', { lob });
    if (field.modified) return this.translate.instant('queue.keyword.edited');
    if (!field.value.trim()) return this.translate.instant(field.source === 'manual' ? 'queue.keyword.manual' : 'queue.keyword.notFound');
    if (field.confidence === null) return '';
    return this.translate.instant(field.origin === 'page' ? 'queue.keyword.fromPage' : 'queue.keyword.fromDocument', {
      value: field.confidence,
      lob,
    });
  }

  trackById(_: number, field: KeywordField): string {
    return field.id;
  }
}
