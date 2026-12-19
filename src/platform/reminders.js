// Browser review keeps desired plans without claiming device notification support.
export function createReminderPlatform() {
  return {
    available: false,
    async permission() { return 'unavailable'; },
    async requestPermission() { return 'unavailable'; },
    async list() { return []; },
    async schedule() { throw new Error('Device notifications are unavailable in this build.'); },
    async cancel() { throw new Error('Device reminder cancellation is unavailable in this build.'); },
  };
}
