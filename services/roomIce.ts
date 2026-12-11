/// <reference types="vite/client" />

const STUN_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:global.stun.twilio.com:3478' }
];

export const loadRoomIceServers = async (): Promise<RTCIceServer[]> => {
  const endpoint = import.meta.env.VITE_IMPOSTER_TURN_URL;
  if (!endpoint) return STUN_SERVERS;

  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
    if (!response.ok) return STUN_SERVERS;
    const payload = await response.json() as RTCIceServer[] | { iceServers?: RTCIceServer | RTCIceServer[] } | null;
    const iceServers = Array.isArray(payload) ? payload : payload?.iceServers;
    const entries = Array.isArray(iceServers) ? iceServers : iceServers ? [iceServers] : [];
    const relays = entries.flatMap(entry => {
      if (!entry || typeof entry.username !== 'string' || typeof entry.credential !== 'string') return [];
      const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter(
        url => typeof url === 'string' && /^turns?:/i.test(url) && !/:53(?:\?|$)/.test(url)
      );
      return urls.length ? [{ urls, username: entry.username, credential: entry.credential }] : [];
    });
    return [...STUN_SERVERS, ...relays];
  } catch {
    // Keep direct joins available if the optional credential service is down.
    return STUN_SERVERS;
  }
};
