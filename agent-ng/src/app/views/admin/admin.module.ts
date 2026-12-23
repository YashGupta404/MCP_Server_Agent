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
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule, Routes } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { SatCategoryTag, SatStatusTag } from '@hylandsoftware/satori-ui/tag';
import { ProfileListView } from './profile-list.view';
import { ProfileReviewComponent } from './profile-review.component';
import { ProfileWizardView } from './profile-wizard.view';
import { SystemFormView } from './system-form.view';
import { SystemListView } from './system-list.view';

const ROUTES: Routes = [
  { path: '', component: ProfileListView },
  { path: 'systems', component: SystemListView },
  { path: 'systems/new', component: SystemFormView },
  { path: 'systems/:type/:id', component: SystemFormView },
  { path: 'new', component: ProfileWizardView },
  { path: ':id', component: ProfileWizardView },
];

@NgModule({
  declarations: [ProfileListView, ProfileWizardView, ProfileReviewComponent, SystemListView, SystemFormView],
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
    MatSlideToggleModule,
    MatSnackBarModule,
    MatTooltipModule,
    TranslateModule,
    SatCategoryTag,
    SatStatusTag,
    RouterModule.forChild(ROUTES),
  ],
})
export class AdminModule {}
