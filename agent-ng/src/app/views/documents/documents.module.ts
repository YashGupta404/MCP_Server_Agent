import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule, Routes } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { SatCategoryTag, SatStatusTag } from '@hylandsoftware/satori-ui/tag';
import { SatViewerHighlightBlockLayerModule, SatViewerModule, SatViewerToolbarModule } from '@hylandsoftware/satori-viewer';
import { DocumentsView } from './documents.view';
import { KeywordFormComponent } from './keyword-form.component';
import { RecordBarComponent } from './record-bar.component';
import { UploadQueueComponent } from './upload-queue.component';
import { UploadReviewComponent } from './upload-review.component';

const ROUTES: Routes = [{ path: '', component: DocumentsView }];

@NgModule({
  declarations: [DocumentsView, RecordBarComponent, KeywordFormComponent, UploadQueueComponent, UploadReviewComponent],
  imports: [
    CommonModule,
    FormsModule,
    MatButtonModule,
    MatCardModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatPaginatorModule,
    MatProgressBarModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatSnackBarModule,
    MatTooltipModule,
    TranslateModule,
    SatCategoryTag,
    SatStatusTag,
    SatViewerModule,
    SatViewerHighlightBlockLayerModule,
    SatViewerToolbarModule,
    RouterModule.forChild(ROUTES),
  ],
})
export class DocumentsModule {}
