// Shared by the background worker and the popup.
export const DEFAULTS = {
  maxLoadedTabs: 20,     // 0 = no tab limit
  softFloorGB: 4,        // below this, sleep old tabs but respect grace periods; 0 = off
  memoryFloorGB: 2,      // below this, ignore grace periods; 0 = off
  minIdleSeconds: 300,   // grace period for background tabs
  windowIdleMinutes: 10, // grace period for the visible tab of an unfocused window
  sleepWindows: true,    // may the visible tab of an unfocused window sleep?
  protectPinned: true,
  protectForms: true,
  neverSleep: ['meet.google.com'], // hostnames; subdomains included
};
