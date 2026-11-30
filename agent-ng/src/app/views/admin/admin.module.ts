import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule, Routes } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { SatCategoryTag, SatStatusTag } from '@hylandsoftware/satori-ui/tag';
import { ProfileListView } from './profile-list.view';
import { ProfileReviewComponent } from './profile-review.component';
import { ProfileWizardView } from './profile-wizard.view';

const ROUTES: Routes = [
  { path: '', component: ProfileListView },
  { path: 'new', component: ProfileWizardView },
  { path: ':id', component: ProfileWizardView },
];

@NgModule({
  declarations: [ProfileListView, ProfileWizardView, ProfileReviewComponent],
  imports: [
    CommonModule,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MatSnackBarModule,
    MatTooltipModule,
    TranslateModule,
    SatCategoryTag,
    SatStatusTag,
    RouterModule.forChild(ROUTES),
  ],
})
export class AdminModule {}
