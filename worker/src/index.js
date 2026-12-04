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
    if (url.pathname === '/live') {
      const room = (url.searchParams.get('room') || '').toUpperCase();
      if (!/^[A-Z0-9]{4,12}$/.test(room)) return Response.json({ live: false }, { headers: CORS });
      try {
        const r = await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch('https://room/live');
        return Response.json(await r.json(), { headers: CORS });
      } catch (_) { return Response.json({ live: false }, { headers: CORS }); }
    }
    if (url.pathname === '/turn') {
      const fallback = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
      // Gate: relay credentials only for a live room (host connected and published) and with a per-room hourly cap.
      const room = (url.searchParams.get('room') || '').toUpperCase();
      let allowed = false;
      if (/^[A-Z0-9]{4,12}$/.test(room)) {
        try {
          const r = await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch('https://room/active');
          const aj = await r.json(); allowed = aj.ok === true;
        } catch (_) {}
      }
      if (!allowed) return Response.json({ iceServers: fallback, turn: false }, { headers: CORS });
      if (env.METERED_DOMAIN && env.METERED_SECRET) {
        try {
          const now = Date.now();
          if (!globalThis.__ice || globalThis.__ice.exp < now) {
            // The free Metered plan allows only a few credentials. Create ONE non-expiring credential once,
            // keep its apiKey in a Durable Object, and reuse it forever.
            const cfg = env.ROOMS.get(env.ROOMS.idFromName('__cfg__'));
            let apiKey = (await (await cfg.fetch('https://room/cfg')).json()).apiKey;
            if (!apiKey) {
              const c = await fetch(`https://${env.METERED_DOMAIN}/api/v1/turn/credential?secretKey=${env.METERED_SECRET}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ label: 'airdeck-main' }),
              });
              const cj = await c.json();
              if (!cj.apiKey) return Response.json({ iceServers: fallback, turn: false }, { headers: CORS });
              apiKey = cj.apiKey;
              await cfg.fetch('https://room/cfg', { method: 'POST', body: JSON.stringify({ apiKey }) });
            }
            const r = await fetch(`https://${env.METERED_DOMAIN}/api/v1/turn/credentials?apiKey=${apiKey}`);
            const j = await r.json();
            if (Array.isArray(j) && j.length) globalThis.__ice = { ice: j, exp: now + 3600 * 1000 };
            else return Response.json({ iceServers: fallback, turn: false }, { headers: CORS });
          }
          if (globalThis.__ice) return Response.json({ iceServers: globalThis.__ice.ice, turn: true }, { headers: CORS });
        } catch (e) { return Response.json({ iceServers: fallback, turn: false }, { headers: CORS }); }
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
  constructor(state) {
    this.state = state;
    this.socks = new Map(); // ws -> Set(topics)
    this.retained = new Map(); // topic -> {msg, ws}
  }
  async fetch(req) {
    if (new URL(req.url).pathname === '/cfg') {
      if (req.method === 'POST') {
        await this.state.storage.put('cfg', JSON.parse(await req.text()));
        return Response.json({ ok: true });
      }
      return Response.json((await this.state.storage.get('cfg')) || {});
    }
    if (new URL(req.url).pathname === '/live') {
      return Response.json({ live: this.socks.size > 0 && this.retained.size > 0 });
    }
    if (new URL(req.url).pathname === '/active') {
      const now = Date.now();
      this.turnHits = (this.turnHits || []).filter((t) => now - t < 3600000);
      const live = this.socks.size > 0 && this.retained.size > 0;
      const ok = live && this.turnHits.length < 120;
      if (ok) this.turnHits.push(now);
      return Response.json({ ok });
    }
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
