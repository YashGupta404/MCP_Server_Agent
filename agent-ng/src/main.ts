import { provideZoneChangeDetection } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';
import { AppConfigService } from './app/services/app-config.service';

// Load runtime config (configs.json) into Settings.config BEFORE bootstrapping (OIFS-style), so
// endpoints/auth aren't baked into the bundle.
new AppConfigService()
  .appConfig$()
  .then(() =>
    platformBrowserDynamic()
      // Angular 21+ bootstraps modules zoneless by default; without this the view only updated on the next click.
      .bootstrapModule(AppModule, { applicationProviders: [provideZoneChangeDetection({ eventCoalescing: true })] })
      .catch((err) => console.error(err)),
  )
  .catch((err) => console.error('App bootstrap failed; config could not load', err));
