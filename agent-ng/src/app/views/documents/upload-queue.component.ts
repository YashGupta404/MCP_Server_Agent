import { ChangeDetectorRef, Component, EventEmitter, Input, NgZone, OnChanges, OnDestroy, OnInit, Output } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { Subscription } from 'rxjs';
import { PageRenderService } from '../../services/page-render.service';
import { UploadItem, UploadQueueService, UploadTarget } from '../../services/upload-queue.service';
import { UploadReviewComponent } from './upload-review.component';

type Tone = 'info' | 'success' | 'warning' | 'important';

// Upload tab: files for the open record are read and indexed in the background, shown as tiles with their
// document type and lowest keyword confidence, and uploaded one by one or all together.
@Component({
  selector: 'agent-upload-queue',
  templateUrl: './upload-queue.component.html',
  styleUrl: './upload-queue.component.scss',
  standalone: false,
})
export class UploadQueueComponent implements OnInit, OnChanges, OnDestroy {
  @Input() target: UploadTarget | null = null;
  @Output() readonly uploaded = new EventEmitter<number>();

  items: UploadItem[] = [];
  openId = '';
  selectedId = '';
  dragging = false;
  uploading = false;
  readonly thumbs = new Map<string, string | null>();
  private sub?: Subscription;

  constructor(
    readonly queue: UploadQueueService,
    private readonly render: PageRenderService,
    private readonly dialog: MatDialog,
    private readonly snackBar: MatSnackBar,
    private readonly translate: TranslateService,
    private readonly cdr: ChangeDetectorRef,
    private readonly zone: NgZone,
  ) {}

  ngOnInit(): void {
    this.sub = this.queue.changed.subscribe(() => this.refresh());
    this.refresh();
  }

  ngOnChanges(): void {
    this.refresh();
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    for (const url of this.thumbs.values()) if (url) URL.revokeObjectURL(url);
  }

  onPicked(input: HTMLInputElement): void {
    this.add(input.files);
    input.value = '';
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging = false;
    this.add(event.dataTransfer?.files ?? null);
  }

  busy(item: UploadItem): boolean {
    return item.status === 'queued' || item.status === 'reading';
  }

  typeName(item: UploadItem): string {
    return item.candidates.find((c) => c.id === item.documentTypeId)?.name || '';
  }

  isLow(item: UploadItem): boolean {
    return item.status === 'ready' && !item.reviewed && this.queue.score(item).low > 0;
  }

  hasErrors(item: UploadItem): boolean {
    return Object.keys(this.queue.errors(item)).length > 0;
  }

  status(item: UploadItem): { key: string; tone: Tone } {
    switch (item.status) {
      case 'queued':
        return { key: 'queue.status.queued', tone: 'info' };
      case 'reading':
        return { key: 'queue.status.reading', tone: 'info' };
      case 'uploading':
        return { key: 'queue.status.uploading', tone: 'info' };
      case 'uploaded':
        return { key: 'queue.status.uploaded', tone: 'success' };
      case 'failed':
        return { key: item.candidates.length ? 'queue.status.uploadFailed' : 'queue.status.readFailed', tone: 'important' };
    }
    if (this.hasErrors(item)) return { key: 'queue.status.check', tone: 'warning' };
    if (this.isLow(item)) return { key: 'queue.status.low', tone: 'warning' };
    return { key: item.reviewed ? 'queue.status.reviewed' : 'queue.status.ready', tone: 'success' };
  }

  scoreText(item: UploadItem): string {
    const score = this.queue.score(item).score;
    return score === null ? '—' : `${score}%`;
  }

  scoreHint(item: UploadItem): string {
    const s = this.queue.score(item);
    const score = this.scoreText(item);
    return s.low
      ? this.translate.instant('queue.keywordsHintLow', { score, count: s.low })
      : this.translate.instant('queue.keywordsHint', { score });
  }

  format(item: UploadItem): string {
    const ext = /\.([a-z0-9]+)$/i.exec(item.file.name)?.[1]?.toUpperCase();
    return ext || (item.file.type.startsWith('image/') ? 'IMAGE' : 'FILE');
  }

  size(item: UploadItem): string {
    return `${Math.max(1, Math.round(item.file.size / 1024))} KB`;
  }

  icon(item: UploadItem): string {
    return item.file.type.startsWith('image/') ? 'image' : this.format(item) === 'PDF' ? 'pdf' : 'document';
  }

  toggleKeywords(item: UploadItem): void {
    this.openId = this.openId === item.id ? '' : item.id;
  }

  select(item: UploadItem): void {
    this.selectedId = this.selectedId === item.id ? '' : item.id;
  }

  review(item: UploadItem): void {
    this.dialog
      .open(UploadReviewComponent, {
        data: { item },
        panelClass: ['satori', 'review-dialog'],
        width: '100vw',
        height: '100vh',
        maxWidth: '100vw',
        maxHeight: '100vh',
        restoreFocus: true,
      })
      .afterClosed()
      .subscribe(() => this.refresh());
  }

  remove(item: UploadItem): void {
    const url = this.thumbs.get(item.id);
    if (url) URL.revokeObjectURL(url);
    this.thumbs.delete(item.id);
    if (this.openId === item.id) this.openId = '';
    if (this.selectedId === item.id) this.selectedId = '';
    this.queue.remove(item);
  }

  clearUploaded(): void {
    for (const item of this.items.filter((i) => i.status === 'uploaded')) this.remove(item);
  }

  get hasUploaded(): boolean {
    return this.items.some((i) => i.status === 'uploaded');
  }

  get selected(): UploadItem | undefined {
    return this.items.find((i) => i.id === this.selectedId);
  }

  get uploadable(): UploadItem[] {
    return this.items.filter((i) => this.queue.canUpload(i));
  }

  get canUploadSelected(): boolean {
    const item = this.selected;
    return !this.uploading && !!item && this.queue.canUpload(item);
  }

  async uploadSelected(): Promise<void> {
    if (this.selected) await this.run([this.selected]);
  }

  async uploadAll(): Promise<void> {
    await this.run(this.uploadable);
  }

  trackById(_: number, item: UploadItem): string {
    return item.id;
  }

  private add(files: FileList | null): void {
    if (!files?.length || !this.target) return;
    void this.queue.add(Array.from(files), this.target);
  }

  private async run(items: UploadItem[]): Promise<void> {
    if (!items.length) return;
    this.uploading = true;
    try {
      const count = await this.queue.upload(items);
      const failed = items.filter((i) => i.status === 'failed').length;
      if (count) {
        this.snackBar.open(this.translate.instant('queue.uploaded', { count }), undefined, { duration: 4000, panelClass: 'satori' });
        this.uploaded.emit(count);
      }
      if (failed) {
        this.snackBar.open(this.translate.instant('queue.uploadFailed', { count: failed }), this.translate.instant('queue.ok'), {
          panelClass: 'satori',
        });
      }
    } finally {
      this.uploading = false;
      this.refresh();
    }
  }

  private refresh(): void {
    this.zone.run(() => {
      this.items = this.queue.forTarget(this.target);
      for (const item of this.items) {
        if (this.thumbs.has(item.id)) continue;
        this.thumbs.set(item.id, null);
        void this.render
          .thumbnail(item.file)
          .then((url) =>
            this.zone.run(() => {
              this.thumbs.set(item.id, url);
              this.cdr.markForCheck();
            }),
          )
          .catch(() => undefined);
      }
      this.cdr.markForCheck();
    });
  }
}
