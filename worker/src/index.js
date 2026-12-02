// AirDeck private signaling + TURN credentials (Cloudflare Worker + Durable Object).
// /ws?room=CODE   WebSocket pub/sub scoped to one room (messages never leave the room)
// /turn           ICE servers: Metered TURN (secrets METERED_DOMAIN, METERED_SECRET), or Cloudflare TURN (TURN_KEY_ID, TURN_API_TOKEN), else STUN
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (url.pathname === '/ws') {
      const room = (url.searchParams.get('room') || '').toUpperCase();
      if (!/^[A-Z0-9]{4,12}$/.test(room)) return new Response('bad room', { status: 400 });
      const id = env.ROOMS.idFromName(room);
      return env.ROOMS.get(id).fetch(req);
    }
    if (url.pathname === '/turn') {
      const fallback = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
      if (env.METERED_DOMAIN && env.METERED_SECRET) {
        try {
          const now = Date.now();
          if (!globalThis.__ice || globalThis.__ice.exp < now) {
            const c = await fetch(`https://${env.METERED_DOMAIN}/api/v1/turn/credential?secretKey=${env.METERED_SECRET}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ expiryInSeconds: 14400, label: 'airdeck' }),
            });
            const cj = await c.json();
            const r = await fetch(`https://${env.METERED_DOMAIN}/api/v1/turn/credentials?apiKey=${cj.apiKey}`);
            const j = await r.json();
            if (Array.isArray(j) && j.length) globalThis.__ice = { ice: j, exp: now + 3 * 3600 * 1000 };
          }
          if (globalThis.__ice) return Response.json({ iceServers: globalThis.__ice.ice, turn: true }, { headers: CORS });
        } catch (_) {}
      }
      if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) {
        return Response.json({ iceServers: fallback, turn: false }, { headers: CORS });
      }
      try {
        const r = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ttl: 86400 }),
          }
        );
        const j = await r.json();
        if (j.iceServers) return Response.json({ iceServers: j.iceServers, turn: true }, { headers: CORS });
      } catch (_) {}
      return Response.json({ iceServers: fallback, turn: false }, { headers: CORS });
    }
    return new Response('AirDeck signaling OK', { headers: CORS });
  },
};

export class Room {
  constructor() {
    this.socks = new Map(); // ws -> Set(topics)
    this.retained = new Map(); // topic -> {msg, ws}
  }
  async fetch(req) {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    this.socks.set(server, new Set());
    server.addEventListener('message', (e) => this.onMsg(server, e.data));
    const close = () => this.onClose(server);
    server.addEventListener('close', close);
    server.addEventListener('error', close);
    return new Response(null, { status: 101, webSocket: client });
  }
  onMsg(ws, data) {
    if (typeof data !== 'string' || data.length > 200000) return;
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof m.topic !== 'string' || m.topic.length > 200) return;
    if (m.op === 'sub') {
      this.socks.get(ws)?.add(m.topic);
      const r = this.retained.get(m.topic);
      if (r) ws.send(JSON.stringify({ topic: m.topic, msg: r.msg }));
    } else if (m.op === 'pub') {
      if (m.retain) {
        if (m.msg == null) this.retained.delete(m.topic);
        else this.retained.set(m.topic, { msg: m.msg, ws });
      }
      if (m.msg == null) return;
      const out = JSON.stringify({ topic: m.topic, msg: m.msg });
      for (const [s, topics] of this.socks) {
        if (s !== ws && topics.has(m.topic)) {
          try {
            s.send(out);
          } catch {}
        }
      }
    } else if (m.op === 'ping') {
      ws.send('{"op":"pong"}');
    }
  }
  onClose(ws) {
    this.socks.delete(ws);
    for (const [t, r] of this.retained) if (r.ws === ws) this.retained.delete(t);
  }
}
