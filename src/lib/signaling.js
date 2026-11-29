// Tiny pub/sub signaling over free public MQTT-over-WebSocket brokers.
// Only used to exchange join requests and WebRTC offers/answers/ICE.
// All real data (video, slides, events) goes over WebRTC data channels / media.
// We connect to several brokers at once and de-duplicate, so one broker being
// down does not break joining. Swap BROKERS for your own server later.
import mqtt from 'mqtt';

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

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

const rid = () => Math.random().toString(36).slice(2, 10);

export class Signaling {
  /**
   * @param {{will?: {topic:string,payload:string,retain?:boolean}}} opts
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.clients = [];
    this.handlers = new Map(); // topic -> fn(msg)
    this.seen = new Set();
    this.onStatus = () => {};
  }

  connect() {
    BROKERS.forEach((url) => {
      const c = mqtt.connect(url, {
        clientId: 'adk_' + rid() + rid(),
        reconnectPeriod: 3000,
        connectTimeout: 8000,
        clean: true,
        will: this.opts.will
          ? {
              topic: this.opts.will.topic,
              payload: this.opts.will.payload,
              retain: !!this.opts.will.retain,
              qos: 0,
            }
          : undefined,
      });
      c.on('connect', () => {
        for (const t of this.handlers.keys()) c.subscribe(t, { qos: 0 });
        this.onStatus(this.connectedCount());
      });
      c.on('close', () => this.onStatus(this.connectedCount()));
      c.on('error', () => {});
      c.on('message', (topic, payload) => {
        let msg;
        try {
          msg = JSON.parse(payload.toString());
        } catch {
          return;
        }
        if (msg && msg.m) {
          if (this.seen.has(msg.m)) return;
          this.seen.add(msg.m);
          if (this.seen.size > 500) this.seen = new Set([...this.seen].slice(-200));
        }
        const h = this.handlers.get(topic);
        if (h) h(msg, topic);
      });
      this.clients.push(c);
    });
  }

  connectedCount() {
    return this.clients.filter((c) => c.connected).length;
  }

  subscribe(topic, fn) {
    this.handlers.set(topic, fn);
    this.clients.forEach((c) => c.connected && c.subscribe(topic, { qos: 0 }));
  }

  publish(topic, msg, retain = false) {
    const body = JSON.stringify({ ...msg, m: rid() + rid() });
    this.clients.forEach((c) => c.connected && c.publish(topic, body, { qos: 0, retain }));
  }

  clearRetained(topic) {
    this.clients.forEach((c) => c.connected && c.publish(topic, '', { qos: 0, retain: true }));
  }

  close() {
    this.clients.forEach((c) => c.end(true));
    this.clients = [];
  }
}
