// Built-in business objects for known (gallery) apps. Values are lowercase because the panel's context
// detector and the solution configs use lowercase busObject names. Labels/descriptions live in
// i18n under admin.catalog.<lob>.<value>. Unknown apps have no entries: the admin adds them.
export interface LobObjectDef {
  value: string;
  icon: string;
  popular: boolean;
}

const LOB_OBJECTS: Record<string, LobObjectDef[]> = {
  salesforce: [
    { value: 'account', icon: 'graph_org', popular: true },
    { value: 'contact', icon: 'user', popular: true },
    { value: 'opportunity', icon: 'currency_dollar', popular: true },
    { value: 'case', icon: 'ticket_star', popular: true },
    { value: 'lead', icon: 'add_user', popular: false },
    { value: 'campaign', icon: 'emails', popular: false },
    { value: 'contract', icon: 'document', popular: false },
  ],
  servicenow: [
    { value: 'incident', icon: 'report_problem', popular: true },
    { value: 'change_request', icon: 'sync', popular: true },
    { value: 'problem', icon: 'error', popular: true },
    { value: 'sc_req_item', icon: 'tasks_edit', popular: false },
  ],
  workday: [{ value: 'employee', icon: 'user_square', popular: true }],
  jira: [
    { value: 'issue', icon: 'ticket_star', popular: true },
    { value: 'project', icon: 'folder', popular: true },
    { value: 'sprint', icon: 'sync', popular: false },
  ],
};

export function lobObjects(lob: string | null | undefined): LobObjectDef[] {
  return LOB_OBJECTS[(lob || '').toLowerCase()] ?? [];
}
