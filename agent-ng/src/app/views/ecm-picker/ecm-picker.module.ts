import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule, Routes } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { EcmPickerView } from './ecm-picker.view';

const ROUTES: Routes = [{ path: '', component: EcmPickerView }];

@NgModule({
  declarations: [EcmPickerView],
  imports: [CommonModule, FormsModule, MatButtonModule, MatIconModule, MatMenuModule, MatTooltipModule, TranslateModule, RouterModule.forChild(ROUTES)],
})
export class EcmPickerModule {}
