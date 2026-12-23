import { SystemConfig } from '../../types/system-config.model';

const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

/** Translation key of a system type label ("OnBase via Content Federation Services", ...). */
export function systemTypeKey(type: string): string {
  const known = ['cic', 'onbase', 'nuxeo', 'alfresco', 'perceptive'];
  const t = (type || '').toLowerCase();
  return known.includes(t) ? `admin.systemConfigs.types.${t}` : 'admin.systemConfigs.types.other';
}

/** The built-in CIC entry UCEB shows before the first system configuration is created; it can't be edited. */
export function isVirtualSystem(s: Pick<SystemConfig, 'systemConfigId'>): boolean {
  return s.systemConfigId === EMPTY_GUID;
}
