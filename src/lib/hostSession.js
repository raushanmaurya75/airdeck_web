// Host side of an AirDeck room.
//  - signaling over public MQTT (join, approval, WebRTC offer/answer/ICE)
//  - one RTCPeerConnection per TV (no limit in code; bandwidth is the limit)
//  - 'ctl' data channel: live events (page, scroll, pointer, video state)
//  - 'bulk' data channel: slide images pushed once, in chunks
//  - one sendonly video + audio transceiver per TV: live video / screen share
import { Signaling, ROOT, getIceServers } from './signaling.js';

const CHUNK = 24 * 1024;

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x2000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x2000));
  return btoa(s);
}

export class HostSession {
  constructor({ code, name = 'AirDeck Room', approval = false, bitrateKbps = 2500 }) {
    this.code = code;
    this.name = name;
    this.approval = approval;
    this.bitrateKbps = bitrateKbps;
    this.base = `${ROOT}/${code}`;
    this.peers = new Map(); // id -> peer
    this.pending = new Map(); // id -> {id,name}
    this.turnIds = new Set(); // TVs whose direct connection failed: later attempts start with the relay
    this.stream = null;
    this.deck = null; // {id,name,pages:[{blob,w,h,chunks?}]}
    this.view = { mode: 'slide', page: 0, y: 0, zoom: 1, cx: 0.5, cy: 0.5 };
    this.content = 'idle'; // idle | deck | video | screen
    this.blank = false;
    this.ticker = '';
    this.onChange = () => {};
    this.onSignalStatus = () => {};
    this.sig = new Signaling(code);
    this._ping = null;
  }

  start() {
    this.sig.onStatus = (n) => this.onSignalStatus(n);
    this.sig.connect();
    this.sig.subscribe(`${this.base}/host`, (m) => this._onSignal(m));
    this._publishStatus();
    this._statusTimer = setInterval(() => this._publishStatus(), 20000);
    this._ping = setInterval(() => this._pingAll(), 3000);
    // brokers connect asynchronously; re-publish shortly after start

  }

  stop() {
    clearInterval(this._statusTimer);
    clearInterval(this._ping);
    this.peers.forEach((p) => {
      this._sendTo(p, { t: 'bye' });
      this._closePeer(p);
    });
    this.peers.clear();
    this.sig.clearRetained(`${this.base}/status`);
    setTimeout(() => this.sig.close(), 300);
  }

  setApproval(on) {
    this.approval = on;
    this._publishStatus();
    this.onChange();
  }

  _publishStatus() {
    this.sig.publish(
      `${this.base}/status`,
      { open: true, name: this.name, approval: this.approval, tvs: this.connectedCount() },
      true
    );
  }

  connectedCount() {
    return [...this.peers.values()].filter((p) => p.status === 'connected').length;
  }

  list() {
    return [
      ...[...this.peers.values()].map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        rtt: p.rtt,
        info: p.info || '',
      })),
      ...[...this.pending.values()].map((p) => ({ id: p.id, name: p.name, status: 'pending' })),
    ];
  }

  // ---------- signaling ----------
  _tvTopic(id) {
    return `${this.base}/tv/${id}`;
  }

  _onSignal(m) {
    if (!m || !m.id) return;
    if (m.t === 'join') {
      const existing = this.peers.get(m.id);
      if (existing) {
        if (existing.sid === (m.sid || '')) return; // retried join of the same attempt
        this._closePeer(existing); // TV restarted its connection
        this.peers.delete(m.id);
      }
      this._lastSid = m.sid || '';
      if (this.approval && !(this.approvedIds && this.approvedIds.has(m.id))) {
        this.pending.set(m.id, { id: m.id, name: m.name || 'TV', sid: m.sid || '' });
        this.sig.publish(this._tvTopic(m.id), { t: 'wait' });
        this.onChange();
        return;
      }
      this._accept(m.id, m.name, m.res, m.sid || '', this.turnIds.has(m.id) ? 1 : 0);
    } else if (m.t === 'answer') {
      const p = this.peers.get(m.id);
      if (p)
        p.pc
          .setRemoteDescription({ type: 'answer', sdp: m.sdp })
          .then(() => {
            (p.q || []).forEach((c) => p.pc.addIceCandidate(c).catch(() => {}));
            p.q = [];
          })
          .catch(() => {});
    } else if (m.t === 'ice') {
      const p = this.peers.get(m.id);
      if (p && m.c) {
        if (p.pc.remoteDescription) p.pc.addIceCandidate(m.c).catch(() => {});
        else (p.q ||= []).push(m.c);
      }
    } else if (m.t === 'leave') {
      const p = this.peers.get(m.id);
      if (p) this._dropPeer(p);
      this.pending.delete(m.id);
      this.onChange();
    }
  }

  approve(id) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    (this.approvedIds ||= new Set()).add(id);
    this._accept(id, p.name, undefined, p.sid);
  }

  deny(id) {
    this.pending.delete(id);
    this.sig.publish(this._tvTopic(id), { t: 'deny' });
    this.onChange();
  }

  kick(id) {
    const p = this.peers.get(id);
    if (p) {
      this._sendTo(p, { t: 'kick' });
      this.sig.publish(this._tvTopic(id), { t: 'kick' });
      this._dropPeer(p);
    }
    this.approvedIds?.delete(id);
  }

  async _accept(id, name, res, sid, attempt = 0) {
    // attempt 0 = STUN only (same-network TVs connect directly, no TURN used at all);
    // attempt 1 = the retry, which adds the TURN relay as the last resort.
    const pc = new RTCPeerConnection({
      iceServers: await getIceServers(this.code, { relay: attempt > 0 }),
      iceCandidatePoolSize: 0,
    });
    const peer = { id, name: name || 'TV', pc, status: 'connecting', rtt: null, info: res || '', sent: new Set(), sid: sid ?? this._lastSid ?? '', turnTried: attempt > 0 };
    this.peers.set(id, peer);
    peer.ctl = pc.createDataChannel('ctl', { ordered: true });
    peer.bulk = pc.createDataChannel('bulk', { ordered: true });
    peer.vT = pc.addTransceiver('video', { direction: 'sendonly' });
    peer.aT = pc.addTransceiver('audio', { direction: 'sendonly' });
    peer.ctl.onopen = () => this._onOpen(peer);
    peer.ctl.onmessage = (e) => this._onTvMsg(peer, e.data);
    pc.onicecandidate = (e) => {
      if (e.candidate) this.sig.publish(this._tvTopic(id), { t: 'ice', c: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') peer.status = 'connected';
      else if (s === 'failed' || s === 'closed') {
        if (s === 'failed' && !peer.turnTried) return this._retryWithTurn(peer);
        this._dropPeer(peer);
        return;
      } else if (s === 'disconnected') {
        peer.status = 'reconnecting';
        clearTimeout(peer._dc);
        peer._dc = setTimeout(() => {
          if (peer.pc.connectionState === 'connected') return;
          if (!peer.turnTried) return this._retryWithTurn(peer);
          this._dropPeer(peer);
        }, 12000);
      } else peer.status = 'connecting';
      this._publishStatus();
      this.onChange();
    };
    await this._applyTracks(peer);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.sig.publish(this._tvTopic(id), { t: 'offer', sdp: offer.sdp, name: this.name, turn: attempt > 0 });
    peer._to = setTimeout(() => peer.status !== 'connected' && this._dropPeer(peer), 30000);
    this.onChange();
  }

  // The direct (host/srflx) attempt failed. Rebuild this TV's connection once with the TURN
  // relay added, and remember the TV so any later attempt starts with the relay straight away.
  _retryWithTurn(peer) {
    if (this.peers.get(peer.id) !== peer) return;
    const { id, name, info, sid } = peer;
    this.turnIds.add(id);
    this._dropPeer(peer);
    this._accept(id, name, info, sid, 1);
  }

  _dropPeer(peer) {
    if (this.peers.get(peer.id) === peer) this.peers.delete(peer.id);
    this._closePeer(peer);
    this._publishStatus();
    this.onChange();
  }

  _closePeer(peer) {
    clearTimeout(peer._to);
    clearTimeout(peer._dc);
    try {
      peer.pc.close();
    } catch {}
  }

  // ---------- data channel ----------
  _onOpen(peer) {
    peer.status = 'connected';
    clearTimeout(peer._to);
    this._sendTo(peer, { t: 'hello', name: this.name, ticker: this.ticker });
    this.syncPeer(peer);
    this._publishStatus();
    this.onChange();
  }

  _onTvMsg(peer, data) {
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m.t === 'pong') {
      peer.rtt = Math.round(performance.now() - m.ts);
      this.onChange();
    } else if (m.t === 'info') {
      peer.info = m.info;
      if (m.name) peer.name = m.name;
      this.onChange();
    } else if (m.t === 'have') {
      peer.sent.add(`${m.deck}:${m.i}`);
    }
  }

  _sendTo(peer, obj) {
    if (peer.ctl && peer.ctl.readyState === 'open') peer.ctl.send(JSON.stringify(obj));
  }

  broadcast(obj) {
    const s = JSON.stringify(obj);
    this.peers.forEach((p) => p.ctl && p.ctl.readyState === 'open' && p.ctl.send(s));
  }

  _pingAll() {
    const ts = performance.now();
    this.broadcast({ t: 'ping', ts });
  }

  // ---------- state ----------
  syncPeer(peer) {
    this._sendTo(peer, { t: 'content', c: this.content });
    this._sendTo(peer, { t: 'blank', on: this.blank });
    this._sendTo(peer, { t: 'ticker', text: this.ticker });
    if (this.deck) {
      this._announceDeck(peer);
      this._sendView(peer);
      this._pushPages(peer);
    }
  }

  setContent(c) {
    this.content = c;
    this.broadcast({ t: 'content', c });
    this.onChange();
  }

  setBlank(on) {
    this.blank = on;
    this.broadcast({ t: 'blank', on });
    this.onChange();
  }

  setTicker(text) {
    this.ticker = text;
    this.broadcast({ t: 'ticker', text });
  }

  // ---------- deck ----------
  _announceDeck(peer) {
    const d = this.deck;
    this._sendTo(peer, {
      t: 'deck',
      id: d.id,
      name: d.name,
      n: d.pages.length,
      dims: d.pages.map((p) => [p.w, p.h]),
    });
  }

  async setDeck(deck) {
    this.deck = deck;
    this.view = { mode: this.view.mode, page: 0, y: 0, zoom: 1, cx: 0.5, cy: 0.5 };
    this.peers.forEach((p) => {
      this._announceDeck(p);
      this._sendView(p);
      this._pushPages(p);
    });
    this.setContent('deck');
  }

  clearDeck() {
    this.deck = null;
    this.broadcast({ t: 'deck', id: null });
    if (this.content === 'deck') this.setContent('idle');
  }

  async _chunksOf(page) {
    if (!page.chunks) {
      const buf = new Uint8Array(await page.blob.arrayBuffer());
      const out = [];
      for (let o = 0; o < buf.length; o += CHUNK) out.push(b64(buf.subarray(o, o + CHUNK)));
      page.chunks = out;
    }
    return page.chunks;
  }

  async _pushPages(peer) {
    const d = this.deck;
    if (!d || peer._pushing === d.id) return;
    peer._pushing = d.id;
    const order = d.pages.map((_, i) => i);
    // current page first, then following pages, then earlier ones
    const cur = this.view.page;
    order.sort((a, b) => ((a - cur + order.length) % order.length) - ((b - cur + order.length) % order.length));
    for (const i of order) {
      if (this.deck !== d || peer.pc.connectionState === 'closed') return;
      if (peer.sent.has(`${d.id}:${i}`)) continue;
      const chunks = await this._chunksOf(d.pages[i]);
      for (let k = 0; k < chunks.length; k++) {
        while (peer.bulk.readyState === 'open' && peer.bulk.bufferedAmount > 1024 * 1024) {
          await new Promise((r) => setTimeout(r, 15));
        }
        if (peer.bulk.readyState !== 'open') {
          peer._pushing = null;
          return;
        }
        peer.bulk.send(JSON.stringify({ t: 'pg', deck: d.id, i, k, K: chunks.length, d: chunks[k] }));
      }
      peer.sent.add(`${d.id}:${i}`);
    }
    peer._pushing = null;
  }

  _sendView(peer) {
    this._sendTo(peer, { t: 'view', ...this.view });
  }

  setView(patch) {
    this.view = { ...this.view, ...patch };
    this.broadcast({ t: 'view', ...this.view });
    this.onChange();
  }

  pointer(x, y, on) {
    this.broadcast({ t: 'ptr', x, y, on });
  }

  scrollTo(y) {
    this.view.y = y;
    this.broadcast({ t: 'view', ...this.view });
  }

  // ---------- media ----------
  async _applyTracks(peer) {
    const v = this.stream && this.stream.getVideoTracks()[0];
    const a = this.stream && this.stream.getAudioTracks()[0];
    try {
      await peer.vT.sender.replaceTrack(v || null);
      await peer.aT.sender.replaceTrack(a || null);
      if (v) this._limitBitrate(peer);
    } catch {}
  }

  async _limitBitrate(peer) {
    try {
      const p = peer.vT.sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = this.bitrateKbps * 1000;
      await peer.vT.sender.setParameters(p);
    } catch {}
  }

  setBitrate(kbps) {
    this.bitrateKbps = kbps;
    this.peers.forEach((p) => this._limitBitrate(p));
  }

  async setStream(stream, content) {
    this.stream = stream;
    await Promise.all([...this.peers.values()].map((p) => this._applyTracks(p)));
    this.setContent(stream ? content : this.deck ? 'deck' : 'idle');
  }

  // stats for UI: outgoing bitrate etc.
  async stats() {
    let bytes = 0;
    for (const p of this.peers.values()) {
      try {
        const r = await p.pc.getStats();
        r.forEach((s) => {
          if (s.type === 'outbound-rtp' && s.kind === 'video') bytes += s.bytesSent || 0;
        });
      } catch {}
    }
    return bytes;
  }
}
