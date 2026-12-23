// Browser receiver (a TV browser, or a second laptop). Same protocol as the Android app.
import { Signaling, ROOT, normalizeCode, getIceServers } from './signaling.js';

const rid = () => Math.random().toString(36).slice(2, 10);

export class ReceiverSession {
  constructor(code, name = 'Web screen') {
    this.code = normalizeCode(code);
    this.id = rid();
    this.sid = rid();
    this.name = name;
    this.base = `${ROOT}/${this.code}`;
    this.sig = new Signaling(this.code);
    this.state = 'connecting'; // connecting | waiting | connected | failed | ended
    this.error = '';
    this.content = 'idle';
    this.blank = false;
    this.ticker = '';
    this.roomName = '';
    this.stream = new MediaStream();
    this.deck = null; // {id, n, dims, pages: [url|null]}
    this.view = { mode: 'slide', page: 0, y: 0, zoom: 1, cx: 0.5, cy: 0.5 };
    this.ptr = { on: false, x: 0, y: 0 };
    this.onChange = () => {};
    this._partial = new Map();
    this._q = [];
    this._left = false;
  }

  start() {
    this.sig.connect();
    this.sig.subscribe(`${this.base}/tv/${this.id}`, (m) => this._onSignal(m));
    this.sig.subscribe(`${this.base}/status`, (m) => {
      if (m.open) {
        this.roomName = m.name || '';
        this.onChange();
      }
    });
    let tries = 0;
    const join = () => this.sig.publish(`${this.base}/host`, { t: 'join', id: this.id, name: this.name, sid: this.sid });
    setTimeout(join, 800);
    this._timer = setInterval(() => {
      if (this._left || this.state === 'connected') return clearInterval(this._timer);
      tries++;
      if (this._gotOffer) return;
      if (tries > 10 && this.state === 'connecting') {
        clearInterval(this._timer);
        this._fail(`Room ${this.code} not found. Check the code and that the host room is open.`);
      } else if (this.state === 'connecting') join();
    }, 2000);
  }

  _fail(msg) {
    this.error = msg;
    this.state = 'failed';
    this.onChange();
  }

  async _onSignal(m) {
    if (m.t === 'wait') {
      if (this.state !== 'connected') this.state = 'waiting';
      this.onChange();
    } else if (m.t === 'deny') this._fail('The host declined this screen.');
    else if (m.t === 'kick') this._end('Removed by host.');
    else if (m.t === 'offer') {
      this._gotOffer = true;
      await this._onOffer(m.sdp, m.turn === true);
    }
    else if (m.t === 'ice' && m.c) {
      if (this.pc && this.pc.remoteDescription) this.pc.addIceCandidate(m.c).catch(() => {});
      else this._q.push(m.c);
    }
  }

  async _onOffer(sdp, useTurn = false) {
    this.pc?.close();
    // useTurn is false for the normal attempt, so no relay candidate is gathered and a
    // same-network TV links directly. The host sets it only on the retry after a failure.
    const pc = (this.pc = new RTCPeerConnection({
      iceServers: await getIceServers(this.code, { relay: useTurn }),
      iceCandidatePoolSize: 0,
    }));
    pc.onicecandidate = (e) => {
      if (e.candidate) this.sig.publish(`${this.base}/host`, { t: 'ice', id: this.id, c: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc || this._left) return;
      if (pc.connectionState !== 'failed') return;
      // Direct link failed: re-join so the host rebuilds this TV with the TURN relay.
      this.state = 'connecting';
      this._gotOffer = false;
      this.onChange();
      setTimeout(() => {
        if (this._left || this.state === 'connected') return;
        this.sig.publish(`${this.base}/host`, { t: 'join', id: this.id, name: this.name, sid: this.sid });
      }, 1500);
    };
    pc.ontrack = (e) => {
      this.stream.addTrack(e.track);
      this.onChange();
    };
    pc.ondatachannel = (e) => {
      const ch = e.channel;
      if (ch.label === 'ctl') {
        this.ctl = ch;
        ch.onopen = () => {
          this.state = 'connected';
          clearInterval(this._timer);
          this._send({ t: 'info', name: this.name, info: `${screen.width}x${screen.height}` });
          this.onChange();
        };
        ch.onmessage = (ev) => this._onCtl(ev.data);
      } else ch.onmessage = (ev) => this._onBulk(ev.data);
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    this._q.forEach((c) => pc.addIceCandidate(c).catch(() => {}));
    this._q = [];
    const ans = await pc.createAnswer();
    await pc.setLocalDescription(ans);
    this.sig.publish(`${this.base}/host`, { t: 'answer', id: this.id, sdp: ans.sdp });
  }

  _send(o) {
    if (this.ctl && this.ctl.readyState === 'open') this.ctl.send(JSON.stringify(o));
  }

  _onCtl(text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    switch (m.t) {
      case 'ping':
        return this._send({ t: 'pong', ts: m.ts });
      case 'hello':
        this.roomName = m.name || this.roomName;
        this.ticker = m.ticker || '';
        break;
      case 'content':
        this.content = m.c;
        break;
      case 'blank':
        this.blank = !!m.on;
        break;
      case 'ticker':
        this.ticker = m.text || '';
        break;
      case 'deck':
        if (!m.id) this.deck = null;
        else if (!this.deck || this.deck.id !== m.id)
          this.deck = { id: m.id, n: m.n, dims: m.dims, pages: new Array(m.n).fill(null) };
        break;
      case 'view':
        this.view = { mode: m.mode, page: m.page, y: m.y, zoom: m.zoom, cx: m.cx, cy: m.cy };
        break;
      case 'ptr':
        this.ptr = { on: m.on, x: m.x, y: m.y };
        break;
      case 'kick':
        return this._end('Removed by host.');
      case 'bye':
        return this._end('Host ended the room.');
      default:
        return;
    }
    this.onChange();
  }

  _onBulk(text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.t !== 'pg' || !this.deck || m.deck !== this.deck.id) return;
    const key = `${m.deck}:${m.i}`;
    let parts = this._partial.get(key);
    if (!parts) this._partial.set(key, (parts = new Array(m.K).fill(null)));
    parts[m.k] = m.d;
    if (parts.every((p) => p)) {
      this._partial.delete(key);
      const bin = parts.map((p) => Uint8Array.from(atob(p), (c) => c.charCodeAt(0)));
      this.deck.pages[m.i] = URL.createObjectURL(new Blob(bin, { type: 'image/jpeg' }));
      this._send({ t: 'have', deck: m.deck, i: m.i });
      this.onChange();
    }
  }

  _end(msg) {
    this.error = msg;
    this.state = 'ended';
    this._left = true;
    this.pc?.close();
    this.onChange();
  }

  leave() {
    this.sig.publish(`${this.base}/host`, { t: 'leave', id: this.id });
    this._left = true;
    clearInterval(this._timer);
    this.pc?.close();
    setTimeout(() => this.sig.close(), 300);
  }
}
