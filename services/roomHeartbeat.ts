const CHECK_INTERVAL_MS = 12_000;
const RESPONSE_GRACE_MS = 36_000;

export const startRoomHeartbeat = (sendCheck: () => void, connectionLost: () => void) => {
  let unansweredSince: number | null = null;
  const check = () => {
    if (document.visibilityState === 'hidden') {
      unansweredSince = null;
      return;
    }
    const now = Date.now();
    if (unansweredSince !== null && now - unansweredSince >= RESPONSE_GRACE_MS) {
      connectionLost();
      return;
    }
    unansweredSince ??= now;
    sendCheck();
  };
  const wake = () => {
    unansweredSince = null;
    check();
  };

  const timer = window.setInterval(check, CHECK_INTERVAL_MS);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return {
    acknowledge: () => { unansweredSince = null; },
    stop: () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    }
  };
};
