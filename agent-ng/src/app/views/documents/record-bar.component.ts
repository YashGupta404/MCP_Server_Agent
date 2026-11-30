import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { NgForm } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { LOW_RECORD_CONFIDENCE, RecordDetection } from '../../services/record-context.service';
import { BusinessObjectRef } from '../../types/integration-profile.model';

// Shows the record the panel works on (found by AI or chosen by the user) and lets the user correct it.
@Component({
  selector: 'agent-record-bar',
  templateUrl: './record-bar.component.html',
  styleUrls: ['./record-bar.component.scss'],
  standalone: false,
})
export class RecordBarComponent implements OnChanges {
  @Input() detection: RecordDetection | null = null;
  @Input() busy = false;
  @Output() readonly chosen = new EventEmitter<{ object: BusinessObjectRef; recordId: string }>();
  @Output() readonly redetect = new EventEmitter<void>();

  editing = false;
  formObject = '';
  formId = '';

  constructor(private readonly translate: TranslateService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['detection']) return;
    const d = this.detection;
    this.editing = !!d && (d.status !== 'found' || this.isLow(d));
    if (this.editing) this.prefill();
  }

  isLow(d: RecordDetection): boolean {
    return d.source === 'ai' && d.status === 'found' && d.confidence < LOW_RECORD_CONFIDENCE;
  }

  // Why the user should check or pick the record; null when the AI result is fine.
  notice(d: RecordDetection): string | null {
    const t = (key: string, params?: object) => this.translate.instant(`record.notice.${key}`, params);
    switch (d.status) {
      case 'notInProfile':
        return t('notInProfile', { type: d.objectType });
      case 'notFound':
        return t('notFound');
      case 'error':
        return t('error', { detail: d.error || '' });
      default:
        return this.isLow(d) ? t('low', { value: d.confidence }) : null;
    }
  }

  startEdit(): void {
    this.prefill();
    this.editing = true;
  }

  cancel(): void {
    this.editing = false;
  }

  submit(form: NgForm): void {
    const object = this.detection?.profileObjects.find((o) => o.value === this.formObject);
    if (form.invalid || !object || !this.formId.trim()) {
      form.control.markAllAsTouched();
      return;
    }
    this.editing = false;
    this.chosen.emit({ object, recordId: this.formId.trim() });
  }

  private prefill(): void {
    const d = this.detection;
    const objects = d?.profileObjects ?? [];
    this.formObject = d?.object?.value ?? (objects.length === 1 ? objects[0].value : '');
    this.formId = d?.recordId ?? '';
  }
}
