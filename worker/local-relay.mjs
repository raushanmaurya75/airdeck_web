// Local test relay with the same protocol as the Worker: node local-relay.mjs [port]
import { WebSocketServer } from 'ws';
const wss = new WebSocketServer({ port: Number(process.argv[2] || 8787) });
const rooms = new Map();
wss.on('connection', (ws, req) => {
  const room = (new URL(req.url, 'http://x').searchParams.get('room') || '').toUpperCase();
  const R = rooms.get(room) || rooms.set(room, { socks: new Map(), ret: new Map() }).get(room);
  R.socks.set(ws, new Set());
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.op === 'sub') { R.socks.get(ws).add(m.topic); const r = R.ret.get(m.topic); if (r) ws.send(JSON.stringify({ topic: m.topic, msg: r.msg })); }
    else if (m.op === 'pub') {
      if (m.retain) { if (m.msg == null) R.ret.delete(m.topic); else R.ret.set(m.topic, { msg: m.msg, ws }); }
      if (m.msg == null) return;
      const out = JSON.stringify({ topic: m.topic, msg: m.msg });
      for (const [s, t] of R.socks) if (s !== ws && t.has(m.topic) && s.readyState === 1) s.send(out);
    }
  });
  ws.on('close', () => { R.socks.delete(ws); for (const [t, r] of R.ret) if (r.ws === ws) R.ret.delete(t); });
});
console.log('relay up');
