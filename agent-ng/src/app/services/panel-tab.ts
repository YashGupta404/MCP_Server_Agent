// HIX-57: the background opens one side panel per tab (ng/index.html?tabId=<id>). Each panel works only with
// its own tab and keeps its own state; null when opened without a tab (e.g. dev in a normal browser tab).
export const panelTabId: number | null = (() => {
  const id = Number(new URLSearchParams(globalThis.location?.search ?? '').get('tabId'));
  return Number.isInteger(id) && id > 0 ? id : null;
})();

// This panel's content system, sent with every BFF call so two tabs can work in different systems.
export const panelState = { system: '' };
