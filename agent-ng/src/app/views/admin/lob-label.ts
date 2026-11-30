import { TranslateService } from '@ngx-translate/core';

// Display name of an app: translated for known apps, title-cased for any other.
export function lobLabel(translate: TranslateService, lob: string | null | undefined): string {
  const value = (lob || '').trim();
  if (!value) return '';
  const key = `admin.lob.${value.toLowerCase()}`;
  const translated = translate.instant(key);
  return translated !== key ? translated : value.charAt(0).toUpperCase() + value.slice(1);
}
