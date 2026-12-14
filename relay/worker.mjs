const TURNIX_ENDPOINT = 'https://turnix.io/api/v1/credentials/ice';
const CREDENTIAL_LIFETIME_SECONDS = 4 * 60 * 60;
const TURN_URL = /^turns?:[a-z0-9-]+\.turnix\.io:\d+(?:\?transport=(?:udp|tcp))?$/i;
const TLS_443_URL = /^turns:[a-z0-9-]+\.turnix\.io:443(?:\?transport=tcp)?$/i;

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/ice' || request.method !== 'GET') {
      return new Response(null, { status: 404 });
    }

    const origin = request.headers.get('Origin');
    if (!origin || origin !== env.APP_ORIGIN) return new Response(null, { status: 403 });

    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Cache-Control': 'no-store',
      Vary: 'Origin'
    };
    const unavailable = (reason, upstreamStatus) => {
      console.warn('TURN credential request unavailable', { reason, upstreamStatus });
      return Response.json({ error: 'Relay unavailable' }, { status: 503, headers });
    };
    const clientIp = request.headers.get('CF-Connecting-IP');
    if (!env.TURNIX_API_TOKEN) return unavailable('missing token');
    if (!env.ISSUANCE_LIMIT || !clientIp) return unavailable('missing rate limiter or client address');

    let stage = 'rate limit';
    try {
      const { success } = await env.ISSUANCE_LIMIT.limit({ key: clientIp });
      if (!success) {
        return Response.json({ error: 'Too many connection attempts' }, {
          status: 429,
          headers: { ...headers, 'Retry-After': '60' }
        });
      }

      stage = 'upstream fetch';
      const upstream = await fetch(TURNIX_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.TURNIX_API_TOKEN}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ttl: CREDENTIAL_LIFETIME_SECONDS,
          preferred_region: 'eu-central'
        }),
        // Read and reject redirect responses without forwarding the token.
        redirect: 'manual',
        signal: AbortSignal.timeout(3000)
      });
      if (!upstream.ok) return unavailable('Turnix API refused the request', upstream.status);

      stage = 'upstream response';
      const payload = await upstream.json();
      if (!Array.isArray(payload?.iceServers)) return unavailable('invalid Turnix response');
      const iceServers = payload.iceServers.flatMap(server => {
        if (
          typeof server?.username !== 'string' || !server.username ||
          typeof server.credential !== 'string' || !server.credential
        ) return [];
        const urls = (Array.isArray(server.urls) ? server.urls : [server.urls])
          .filter(url => typeof url === 'string' && TURN_URL.test(url));
        if (!urls.some(url => TLS_443_URL.test(url))) return [];
        return [{ urls, username: server.username, credential: server.credential }];
      });
      if (!iceServers.length) return unavailable('Turnix response had no TLS/443 relay');

      return Response.json({ iceServers }, { headers });
    } catch (error) {
      return unavailable(`${stage}: ${error?.name ?? 'UnknownError'}`);
    }
  }
};
