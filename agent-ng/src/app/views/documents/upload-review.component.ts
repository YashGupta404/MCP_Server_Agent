import { ChangeDetectorRef, Component, Inject, NgZone, OnDestroy, OnInit } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { TranslateService } from '@ngx-translate/core';
import {
  SatViewerContentItemInfo,
  SatViewerContentItemProjectionWithDependencies,
  SatViewerDataSource,
  SatViewerHighlightBlockDataSource,
  SatViewerImageProjectionComponent,
  SatViewerImageProjectionDataModel,
  SatViewerImageProjectionService,
  SatVrtlDocumentMetadata,
  SatVrtlDocumentProjectionType,
  SatVrtlSmoothScrollProjection,
  SatVrtlTextSearchResult,
} from '@hylandsoftware/satori-viewer';
import { BehaviorSubject, Observable, Subscription, filter, map, of } from 'rxjs';
import { PageImage, PageRenderService } from '../../services/page-render.service';
import { KeywordField, UploadItem, UploadQueueService } from '../../services/upload-queue.service';

// Padding (box units) around a highlighted value so the box doesn't touch the glyphs.
const HIGHLIGHT_PAD = 4;

// The viewer's own strings ship in its package (copied to i18n/satori-viewer/ at build); merged once.
let viewerStrings: Promise<void> | undefined;

function loadViewerStrings(translate: TranslateService): Promise<void> {
  const lang = translate.getCurrentLang() || 'en';
  return (viewerStrings ??= fetch(`i18n/satori-viewer/${lang}.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => {
      if (json) translate.setTranslation(lang, json, true);
    })
    .catch(() => undefined));
}

// Human review: the document's pages in the Satori viewer next to the keyword form; focusing a keyword
// highlights the block its value was read from.
@Component({
  selector: 'agent-upload-review',
  templateUrl: './upload-review.component.html',
  styleUrl: './upload-review.component.scss',
  standalone: false,
})
export class UploadReviewComponent implements OnInit, OnDestroy {
  readonly item: UploadItem;
  readonly highlights = new KeywordHighlights();
  dataSource?: ReviewPages;
  pageCount = 0;
  loading = true;
  noPreview = false;
  showHighlights = true;
  activeId = '';
  private sub?: Subscription;

  constructor(
    @Inject(MAT_DIALOG_DATA) data: { item: UploadItem },
    private readonly ref: MatDialogRef<UploadReviewComponent>,
    private readonly render: PageRenderService,
    readonly queue: UploadQueueService,
    private readonly translate: TranslateService,
    private readonly cdr: ChangeDetectorRef,
    private readonly zone: NgZone,
  ) {
    this.item = data.item;
  }

  async ngOnInit(): Promise<void> {
    // Fields are replaced when the document type changes: re-resolve the highlighted keyword.
    this.sub = this.queue.changed.subscribe(() => this.highlight());
    try {
      const [pages] = await Promise.all([this.render.pages(this.item.file, this.item.image), loadViewerStrings(this.translate)]);
      this.pageCount = pages.length;
      this.noPreview = !pages.length;
      if (pages.length) this.dataSource = new ReviewPages(pages);
    } catch {
      this.noPreview = true;
    } finally {
      this.zone.run(() => {
        this.loading = false;
        this.cdr.detectChanges();
      });
    }
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  get typeName(): string {
    return this.item.candidates.find((c) => c.id === this.item.documentTypeId)?.name || '';
  }

  get active(): KeywordField | undefined {
    return this.item.fields.find((f) => f.id === this.activeId);
  }

  onFocus(field: KeywordField): void {
    this.activeId = field.id;
    this.highlight();
  }

  toggleHighlights(): void {
    this.showHighlights = !this.showHighlights;
    this.highlight();
  }

  // Where the focused keyword's value came from (document location, the page, the record, or the user).
  get note(): string {
    const f = this.active;
    if (!f) return this.translate.instant('review.note.select');
    const lob = this.item.target.lobLabel;
    const params = { name: f.name, lob, page: f.page, evidence: f.evidence || f.aiValue };
    if (f.isRecord) return this.translate.instant('review.note.record', params);
    if (f.source === 'manual' && !f.aiValue) return this.translate.instant('review.note.manual', params);
    if (!f.aiValue) return this.translate.instant('review.note.empty', params);
    if (f.origin === 'page') return this.translate.instant('review.note.page', params);
    if (!f.boxes.length) return this.translate.instant('review.note.notLocated', params);
    return this.translate.instant(f.modified ? 'review.note.documentEdited' : 'review.note.document', params);
  }

  done(): void {
    if (!Object.keys(this.queue.errors(this.item)).length) this.item.reviewed = true;
    this.queue.changed.next();
    this.ref.close();
  }

  private highlight(): void {
    const f = this.active;
    if (!this.showHighlights || !f?.page || !f.boxes.length) this.highlights.clearHighlights();
    else this.highlights.show(`p${f.page}`, f.boxes);
  }
}

// The review document: one image per page, laid out by the viewer's continuous-scroll projection.
class ReviewPages implements SatViewerDataSource {
  constructor(private readonly pages: PageImage[]) {}

  loadDocument$(): Observable<SatVrtlDocumentMetadata> {
    return of({
      documentId: 'upload-review',
      contentItemCount: this.pages.length,
      contentItemMetadata: this.pages.map((p) => ({ id: p.id, naturalSize: { width: p.width, height: p.height } })),
    });
  }

  resolveDocumentProjection(): SatVrtlDocumentProjectionType {
    return SatVrtlSmoothScrollProjection;
  }

  resolveContentItemProjection(): SatViewerContentItemProjectionWithDependencies {
    return {
      projection: SatViewerImageProjectionComponent,
      dependencies: [{ provide: SatViewerImageProjectionService, useValue: new PageImages(this.pages) }],
    };
  }
}

class PageImages extends SatViewerImageProjectionService {
  constructor(private readonly pages: PageImage[]) {
    super();
  }

  loadImage$(info: SatViewerContentItemInfo): Observable<SatViewerImageProjectionDataModel> {
    return info.contentItem$.pipe(
      filter((item) => !!item),
      map((item) => this.pages.find((p) => p.id === item!.id) ?? this.pages[0]),
      map((page) => ({ blob: page.blob, naturalSize: { width: page.width, height: page.height } })),
    );
  }
}

// Highlight blocks in page units (the same units as KE's boxes); the layer scrolls them into view.
class KeywordHighlights implements SatViewerHighlightBlockDataSource {
  private readonly blocks = new BehaviorSubject<SatVrtlTextSearchResult[] | undefined>(undefined);

  connect$(): Observable<SatVrtlTextSearchResult[] | undefined> {
    return this.blocks.asObservable();
  }

  clearHighlights(): void {
    this.blocks.next(undefined);
  }

  show(pageId: string, boxes: number[][]): void {
    this.blocks.next(
      boxes.map(([x1, y1, x2, y2]) => ({
        pageId,
        x: x1 - HIGHLIGHT_PAD,
        y: y1 - HIGHLIGHT_PAD,
        width: x2 - x1 + 2 * HIGHLIGHT_PAD,
        height: y2 - y1 + 2 * HIGHLIGHT_PAD,
      })),
    );
  }
}
