// One ECM system configuration offered in the "Choose your content system" picker.
export interface SystemConfig {
  friendlyName: string;
  systemType: string;
  description?: string;
  isDefault?: boolean;
  isActive?: boolean;
  systemConfigId?: string;
  /** UCEB "active" flag (isActive is the system picked in this panel). */
  enabled?: boolean;
}

export const SYSTEM_TYPES = ['CIC', 'OnBase', 'Nuxeo', 'Alfresco'] as const;

/** Editable fields of a UCEB system configuration (CFS section only; no secrets). */
export interface SystemConfigDetail {
  systemConfigId?: string;
  friendlyName: string;
  description: string;
  systemType: string;
  active: boolean;
  default: boolean;
  baseUrl: string;
  systemIntegrationId: string;
}
