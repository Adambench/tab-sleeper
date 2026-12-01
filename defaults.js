// Shared by the background worker and the popup.
export const DEFAULTS = {
  maxLoadedTabs: 20,   // 0 = no tab limit
  memoryFloorGB: 2,    // 0 = no memory rule
  minIdleSeconds: 60,  // tab-limit rule only
  protectPinned: true,
  protectForms: true,
  neverSleep: [],      // hostnames; subdomains included
};
