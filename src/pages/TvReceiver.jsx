import React, { useEffect, useReducer, useRef, useState } from 'react';
import { ReceiverSession } from '../lib/receiverSession';
import { normalizeCode } from '../lib/signaling';

// Browser receiver: open /tv on a smart TV browser or another screen, type the room code.
export default function TvReceiver() {
  const [, force] = useReducer((n) => n + 1, 0);
  const [code, setCode] = useState(new URLSearchParams(location.search).get('code') || localStorage.getItem('airdeck_last_tv_code') || '');
  const [s, setS] = useState(null);
  const vref = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => () => s && s.leave(), [s]);
  useEffect(() => {
    if (vref.current && s) {
      vref.current.srcObject = s.stream;
      vref.current.play?.().catch(() => {});
    }
  });

  const join = () => {
    if (!normalizeCode(code)) return;
    try { localStorage.setItem('airdeck_last_tv_code', normalizeCode(code)); } catch {}
    const x = new ReceiverSession(code, 'Web screen ' + Math.random().toString(36).slice(2, 5).toUpperCase());
    x.onChange = () => force();
    x.start();
    setS(x);
  };

  if (!s || s.state === 'failed' || s.state === 'ended') {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center gap-4 p-6">
        <h1 className="text-2xl font-bold">AirDeck screen</h1>
        <input
          id="tv-code"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          onKeyDown={(e) => e.key === 'Enter' && join()}
          placeholder="ROOM CODE"
          className="px-4 py-3 rounded bg-neutral-900 border border-neutral-700 text-2xl tracking-[0.3em] text-center"
        />
        <button id="tv-join" onClick={join} className="px-6 py-3 rounded bg-[#D4AF37] text-black font-semibold">
          Join room
        </button>
        {s && s.error && <p className="text-rose-400 text-sm">{s.error}</p>}
      </div>
    );
  }

  const v = s.view;
  const d = s.deck;
  const showVideo = s.content === 'video' || s.content === 'screen';
  return (
    <div className="fixed inset-0 bg-black text-white overflow-hidden" data-state={s.state}>
      <video ref={vref} autoPlay playsInline className={`absolute inset-0 w-full h-full object-contain ${showVideo ? '' : 'hidden'}`} />
      {!showVideo && s.content === 'deck' && d && v.mode === 'slide' && (
        <div className="absolute inset-0 flex items-center justify-center">
          {d.pages[v.page] ? (
            <div style={{ position: 'relative', transform: `scale(${v.zoom})`, transformOrigin: `${v.cx * 100}% ${v.cy * 100}%`, maxWidth: '100%', maxHeight: '100%' }}>
              <img id="tv-slide" src={d.pages[v.page]} alt="" style={{ maxWidth: '100vw', maxHeight: '100vh', display: 'block' }} />
              {s.ptr.on && <Dot x={s.ptr.x} y={s.ptr.y} z={v.zoom} />}
            </div>
          ) : (
            <p>Loading page {v.page + 1}...</p>
          )}
        </div>
      )}
      {!showVideo && s.content === 'deck' && d && v.mode === 'scroll' && (
        <ScrollDeck s={s} refEl={scrollRef} />
      )}
      {!showVideo && s.content !== 'deck' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <p className="text-3xl font-bold">{s.roomName || 'Connected'}</p>
          <p className="text-white/60 mt-2">
            Room {s.code} • {s.state === 'connected' ? 'waiting for the host' : s.state === 'waiting' ? 'waiting for host approval' : 'connecting...'}
          </p>
        </div>
      )}
      {s.ticker && !s.blank && <div className="absolute bottom-0 inset-x-0 bg-black/80 px-6 py-2 text-xl">{s.ticker}</div>}
      {s.blank && <div className="absolute inset-0 bg-black" />}
      <button onClick={() => s.leave() || setS(null)} className="absolute top-3 right-3 text-xs text-white/40">leave</button>
    </div>
  );
}

function Dot({ x, y, z }) {
  return (
    <div
      style={{
        position: 'absolute', left: `${x * 100}%`, top: `${y * 100}%`, width: 22, height: 22,
        marginLeft: -11, marginTop: -11, borderRadius: '50%', background: 'rgba(255,45,45,.85)',
        border: '2px solid #fff', transform: `scale(${1 / z})`, pointerEvents: 'none',
      }}
    />
  );
}

function ScrollDeck({ s, refEl }) {
  const inner = useRef(null);
  useEffect(() => {
    const el = refEl.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    el.scrollTop = Math.max(0, max) * s.view.y;
  });
  return (
    <div ref={refEl} className="absolute inset-0 overflow-hidden">
      <div ref={inner} style={{ position: 'relative' }}>
        {s.deck.pages.map((u, i) =>
          u ? <img key={i} src={u} alt="" style={{ width: '100%', display: 'block' }} /> : (
            <div key={i} style={{ width: '100%', aspectRatio: `${s.deck.dims[i][0]} / ${s.deck.dims[i][1]}` }} />
          )
        )}
        {s.ptr.on && <Dot x={s.ptr.x} y={s.ptr.y} z={1} />}
      </div>
    </div>
  );
}
