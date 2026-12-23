// Private signaling over a WebSocket relay (Cloudflare Worker in /worker, or local-relay.mjs for tests).
// Only join/approval and WebRTC offer/answer/ICE pass through it. Video, slides and events go over WebRTC.
export const SIGNAL_URL =
  (typeof localStorage !== 'undefined' && localStorage.getItem('airdeck_signal_url')) ||
  import.meta.env.VITE_SIGNAL_URL ||
  'https://airdeck-signal.airdeck-hero.workers.dev';

export const ROOT = 'airdeck/v1';
export const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeRoomCode(len = 6) {
  const a = new Uint32Array(len);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => ROOM_ALPHABET[n % ROOM_ALPHABET.length]).join('');
}

export function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const wsUrl = (room) => SIGNAL_URL.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws?room=' + room;

export const STUN_SERVERS = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

let turnCache = null;
/**
 * TURN relay servers, fetched lazily. A first connection attempt never asks for them, so two
 * devices on the same network connect over host/srflx candidates and use no relay bandwidth.
 * Only the retry after a failed direct connection calls this.
 */
export async function getTurnServers(room) {
  if (turnCache) return turnCache;
  try {
    const r = await fetch(SIGNAL_URL.replace(/\/$/, '') + '/turn?room=' + encodeURIComponent(normalizeCode(room || '')));
    const j = await r.json();
    if (j.turn && Array.isArray(j.iceServers)) {
      const relay = j.iceServers.filter((s) => [].concat(s.urls).some((u) => /^turns?:/i.test(String(u))));
      if (relay.length) return (turnCache = relay);
    }
  } catch {}
  return [];
}

/**
 * ICE servers for one attempt. Attempt 0 (the normal case) is STUN only: no relay candidate
 * exists, so a same-network session can never be routed through TURN. `relay: true` is used
 * only for the retry after a direct connection failed, and even then host/srflx pairs keep
 * their higher priority, so the relay stays the last resort.
 */
export async function getIceServers(room, { relay = false } = {}) {
  if (!relay) return STUN_SERVERS;
  const turn = await getTurnServers(room);
  return turn.length ? [...STUN_SERVERS, ...turn] : STUN_SERVERS;
}

export class Signaling {
  constructor(room) {
    this.room = normalizeCode(room);
    this.handlers = new Map();
    this.onStatus = () => {};
    this.ws = null;
    this.closed = false;
    this.queue = [];
    this.retainedPub = new Map();
  }
  connect() {
    if (this.closed) return;
    const ws = (this.ws = new WebSocket(wsUrl(this.room)));
    ws.onopen = () => {
      for (const t of this.handlers.keys()) ws.send(JSON.stringify({ op: 'sub', topic: t }));
      for (const [t, m] of this.retainedPub) ws.send(JSON.stringify({ op: 'pub', topic: t, msg: m, retain: true }));
      this.queue.splice(0).forEach((q) => ws.send(q));
      this.onStatus(1);
      this._hb = setInterval(() => ws.readyState === 1 && ws.send('{"op":"ping","topic":"x"}'), 25000);
    };
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      const h = m.topic && this.handlers.get(m.topic);
      if (h) h(m.msg, m.topic);
    };
    ws.onclose = () => {
      clearInterval(this._hb);
      this.onStatus(0);
      if (!this.closed) setTimeout(() => this.connect(), 2000);
    };
    ws.onerror = () => {};
  }
  connectedCount() {
    return this.ws && this.ws.readyState === 1 ? 1 : 0;
  }
  _send(o) {
    const s = JSON.stringify(o);
    if (this.ws && this.ws.readyState === 1) this.ws.send(s);
    else if (o.op !== 'pub' || !o.retain) this.queue.push(s);
  }
  subscribe(topic, fn) {
    this.handlers.set(topic, fn);
    this._send({ op: 'sub', topic });
  }
  publish(topic, msg, retain = false) {
    if (retain) this.retainedPub.set(topic, msg);
    this._send({ op: 'pub', topic, msg, retain });
  }
  clearRetained(topic) {
    this.retainedPub.delete(topic);
    this._send({ op: 'pub', topic, msg: null, retain: true });
  }
  close() {
    this.closed = true;
    try {
      this.ws && this.ws.close();
    } catch {}
  }
}
