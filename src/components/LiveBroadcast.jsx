import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Film, MonitorUp, Presentation, Upload, Square, ChevronLeft, ChevronRight,
  ScrollText, Layers, ZoomIn, ZoomOut, Crosshair, Link2, EyeOff, Eye,
} from 'lucide-react';
import { buildDeck } from '../lib/deck';
import { useToast } from '../context/ToastContext';

const TABS = [
  { id: 'deck', label: 'Presentation / PDF', icon: Presentation },
  { id: 'video', label: 'Video', icon: Film },
  { id: 'screen', label: 'Screen', icon: MonitorUp },
];

const btn =
  'flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium border border-hairline bg-surface hover:bg-recessed text-primary-token cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors';
const btnPrimary =
  'flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs font-medium btn-ref-primary cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

export default function LiveBroadcast({ session, tick }) {
  const [tab, setTab] = useState('deck');
  return (
    <div className="rounded bg-surface border border-hairline overflow-hidden">
      <div className="flex items-center gap-1 p-2 border-b border-hairline bg-recessed/60 flex-wrap">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-mono cursor-pointer transition-colors ${
              tab === t.id
                ? 'bg-surface border border-brand-accent text-primary-token'
                : 'text-secondary-token hover:text-primary-token border border-transparent'
            }`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-[11px] font-mono text-secondary-token">
            Showing on TVs: <b className="text-primary-token">{session.content}</b>
          </span>
          <button
            className={btn}
            onClick={() => session.setBlank(!session.blank)}
            title="Black out all TVs"
          >
            {session.blank ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            {session.blank ? 'Unblank' : 'Blank'}
          </button>
        </div>
      </div>
      <div className="p-4">
        <div className={tab === 'deck' ? '' : 'hidden'}>
          <DeckPanel session={session} active={tab === 'deck'} tick={tick} />
        </div>
        <div className={tab === 'video' ? '' : 'hidden'}>
          <VideoPanel session={session} />
        </div>
        <div className={tab === 'screen' ? '' : 'hidden'}>
          <ScreenPanel session={session} />
        </div>
      </div>
    </div>
  );
}

/* ---------------- Presentation ---------------- */
function DeckPanel({ session, active, tick }) {
  const { warning, success } = useToast();
  const [deck, setDeck] = useState(null); // {name, urls[], dims[]}
  const [busy, setBusy] = useState('');
  const [page, setPage] = useState(0);
  const [mode, setMode] = useState('slide');
  const [zoom, setZoom] = useState(1);
  const [laser, setLaser] = useState(false);
  const scrollRef = useRef(null);
  const innerRef = useRef(null);
  const slideRef = useRef(null);
  const fileRef = useRef(null);
  const raf = useRef(0);
  const lastPtr = useRef({ x: 0.5, y: 0.5 });
  void tick;

  const onFiles = async (files) => {
    if (!files || !files.length) return;
    try {
      setBusy('Preparing pages...');
      const d = await buildDeck(files, (i, n) => setBusy(`Preparing page ${i}/${n}...`));
      const urls = d.pages.map((p) => URL.createObjectURL(p.blob));
      setDeck({ name: d.name, urls, dims: d.pages.map((p) => [p.w, p.h]) });
      setPage(0);
      setZoom(1);
      await session.setDeck(d);
      success('Presentation live', `${d.pages.length} pages are being sent to all TVs.`);
    } catch (e) {
      warning('Could not open file', e.message || String(e));
    } finally {
      setBusy('');
    }
  };

  const go = useCallback(
    (i) => {
      if (!deck) return;
      const n = Math.max(0, Math.min(deck.urls.length - 1, i));
      setPage(n);
      setZoom(1);
      session.setView({ mode: 'slide', page: n, zoom: 1, cx: 0.5, cy: 0.5 });
    },
    [deck, session]
  );

  useEffect(() => {
    if (!active || !deck) return;
    const k = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (mode !== 'slide') return;
      if (['ArrowRight', 'PageDown', ' '].includes(e.key)) {
        e.preventDefault();
        go(page + 1);
      } else if (['ArrowLeft', 'PageUp'].includes(e.key)) {
        e.preventDefault();
        go(page - 1);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [active, deck, page, mode, go]);

  const changeMode = (m) => {
    setMode(m);
    session.setView({ mode: m, page, y: 0, zoom: 1, cx: 0.5, cy: 0.5 });
    setZoom(1);
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const max = el.scrollHeight - el.clientHeight;
      session.scrollTo(max > 0 ? el.scrollTop / max : 0);
    });
  };

  const onMove = (e, el) => {
    if (!laser || !el) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    lastPtr.current = { x, y };
    const now = performance.now();
    if (now - (onMove.t || 0) < 25) return;
    onMove.t = now;
    session.pointer(x, y, true);
  };

  const changeZoom = (z) => {
    const nz = Math.max(1, Math.min(4, z));
    setZoom(nz);
    const { x, y } = lastPtr.current;
    session.setView({ mode: 'slide', page, zoom: nz, cx: nz === 1 ? 0.5 : x, cy: nz === 1 ? 0.5 : y });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,image/*"
          multiple
          className="hidden"
          onChange={(e) => onFiles(e.target.files)}
        />
        <button className={btnPrimary} onClick={() => fileRef.current?.click()} disabled={!!busy}>
          <Upload className="w-3.5 h-3.5" /> {deck ? 'Change file' : 'Open PDF / images'}
        </button>
        {deck && (
          <>
            <button className={btn} onClick={() => changeMode('slide')} style={mode === 'slide' ? { borderColor: '#D4AF37' } : {}}>
              <Layers className="w-3.5 h-3.5" /> Slides
            </button>
            <button className={btn} onClick={() => changeMode('scroll')} style={mode === 'scroll' ? { borderColor: '#D4AF37' } : {}}>
              <ScrollText className="w-3.5 h-3.5" /> Scroll / Read
            </button>
            <button
              className={btn}
              onClick={() => {
                setLaser(!laser);
                if (laser) session.pointer(0, 0, false);
              }}
              style={laser ? { borderColor: '#D4AF37' } : {}}
            >
              <Crosshair className="w-3.5 h-3.5" /> Pointer {laser ? 'ON' : 'OFF'}
            </button>
            {mode === 'slide' && (
              <>
                <button className={btn} onClick={() => changeZoom(zoom - 0.5)}><ZoomOut className="w-3.5 h-3.5" /></button>
                <span className="text-[11px] font-mono text-secondary-token">{Math.round(zoom * 100)}%</span>
                <button className={btn} onClick={() => changeZoom(zoom + 0.5)}><ZoomIn className="w-3.5 h-3.5" /></button>
              </>
            )}
            <button
              className={btn}
              onClick={() => {
                session.clearDeck();
                setDeck(null);
              }}
            >
              <Square className="w-3.5 h-3.5" /> Close
            </button>
          </>
        )}
        {busy && <span className="text-xs font-mono text-secondary-token">{busy}</span>}
      </div>

      {!deck && (
        <div className="rounded border border-dashed border-hairline p-10 text-center text-xs text-secondary-token">
          Open a PDF (PowerPoint: File &gt; Export &gt; PDF) or slide images. Pages go to every TV once,
          then every slide change, scroll and pointer move is shown live.
        </div>
      )}

      {deck && mode === 'slide' && (
        <div>
          <div
            className="relative bg-black rounded overflow-hidden flex items-center justify-center"
            style={{ aspectRatio: '16 / 9' }}
            onMouseMove={(e) => onMove(e, slideRef.current)}
            onMouseLeave={() => laser && session.pointer(0, 0, false)}
          >
            <img
              ref={slideRef}
              src={deck.urls[page]}
              alt=""
              draggable={false}
              className="max-w-full max-h-full select-none"
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: `${lastPtr.current.x * 100}% ${lastPtr.current.y * 100}%`,
                cursor: laser ? 'crosshair' : 'default',
              }}
            />
          </div>
          <div className="flex items-center justify-center gap-3 mt-3">
            <button className={btn} onClick={() => go(page - 1)} disabled={page === 0}>
              <ChevronLeft className="w-4 h-4" /> Prev
            </button>
            <span className="text-xs font-mono text-primary-token">
              {page + 1} / {deck.urls.length}
            </span>
            <button className={btn} onClick={() => go(page + 1)} disabled={page >= deck.urls.length - 1}>
              Next <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="flex gap-2 mt-3 overflow-x-auto pb-1">
            {deck.urls.map((u, i) => (
              <img
                key={i}
                src={u}
                alt=""
                onClick={() => go(i)}
                className="h-14 rounded cursor-pointer border"
                style={{ borderColor: i === page ? '#D4AF37' : 'transparent', opacity: i === page ? 1 : 0.6 }}
              />
            ))}
          </div>
        </div>
      )}

      {deck && mode === 'scroll' && (
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="rounded bg-black overflow-y-auto"
          style={{ height: '62vh' }}
        >
          <div
            ref={innerRef}
            onMouseMove={(e) => onMove(e, innerRef.current)}
            onMouseLeave={() => laser && session.pointer(0, 0, false)}
            style={{ cursor: laser ? 'crosshair' : 'default' }}
          >
            {deck.urls.map((u, i) => (
              <img key={i} src={u} alt="" draggable={false} className="block w-full select-none" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- Video ---------------- */
function VideoPanel({ session }) {
  const { warning } = useToast();
  const vref = useRef(null);
  const fileRef = useRef(null);
  const [src, setSrc] = useState('');
  const [url, setUrl] = useState('');
  const [live, setLive] = useState(false);
  const [q, setQ] = useState('2500');
  const [loop, setLoop] = useState(false);

  const attach = () => {
    const v = vref.current;
    if (!v) return;
    const cap = v.captureStream || v.mozCaptureStream;
    if (!cap) {
      warning('Browser not supported', 'Use Chrome or Edge on desktop for live video.');
      return;
    }
    // Always capture a fresh stream: after a video ends, the old capture tracks can stay dead on replay.
    const stream = cap.call(v);
    stream.onaddtrack = () => session.setStream(stream, 'video');
    session.setStream(stream, 'video');
    setLive(true);
  };

  const streamAlive = () => {
    const st = session.stream;
    return !!(st && st.getVideoTracks().some((t) => t.readyState === 'live'));
  };

  const stop = () => {
    session.setStream(null);
    setLive(false);
    const v = vref.current;
    if (v) v.pause();
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <input
          ref={fileRef}
          type="file"
          accept="video/*,audio/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              setSrc(URL.createObjectURL(f));
              setLive(false);
            }
          }}
        />
        <button className={btnPrimary} onClick={() => fileRef.current?.click()}>
          <Upload className="w-3.5 h-3.5" /> Choose video file
        </button>
        <div className="flex items-center gap-1">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="or direct .mp4 URL (CORS must allow)"
            className="px-2.5 py-1.5 rounded bg-surface border border-hairline text-xs w-64 text-primary-token"
          />
          <button className={btn} onClick={() => url && (setSrc(url), setLive(false))}>
            <Link2 className="w-3.5 h-3.5" /> Load
          </button>
        </div>
        <select
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            session.setBitrate(Number(e.target.value));
          }}
          className="px-2 py-1.5 rounded bg-surface border border-hairline text-xs text-primary-token"
        >
          <option value="1200">Low (~1.2 Mbps / TV)</option>
          <option value="2500">720p (~2.5 Mbps / TV)</option>
          <option value="4500">1080p (~4.5 Mbps / TV)</option>
        </select>
        <label className="flex items-center gap-1.5 text-xs text-primary-token cursor-pointer">
          <input
            id="video-loop"
            type="checkbox"
            checked={loop}
            onChange={(e) => {
              setLoop(e.target.checked);
              if (vref.current) vref.current.loop = e.target.checked;
            }}
          />
          Loop
        </label>
        {live && (
          <button className={btn} onClick={stop}>
            <Square className="w-3.5 h-3.5" /> Stop on TVs
          </button>
        )}
      </div>
      <div className="bg-black rounded overflow-hidden" style={{ aspectRatio: '16 / 9' }}>
        {src ? (
          <video
            ref={vref}
            src={src}
            controls
            crossOrigin={src.startsWith("blob:") ? undefined : "anonymous"}
            preload="auto"
            playsInline
            className="w-full h-full"
            loop={loop}
            onPlay={() => (!live || !streamAlive()) && attach()}
            onSeeked={() => !streamAlive() && attach()}
            onError={() => warning('Video error', 'Could not load this video. Try a local file.')}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-xs text-secondary-token">
            Pick a file, press play: it streams live to every TV. Pause and seek work too.
          </div>
        )}
      </div>
      <p className="text-[11px] font-mono text-secondary-token">
        {live ? 'LIVE to TVs. ' : ''}Keep this tab open and in front. Each TV uses about {(Number(q) / 1000).toFixed(1)} Mbps of your upload.
      </p>
    </div>
  );
}

/* ---------------- Screen ---------------- */
function ScreenPanel({ session }) {
  const { warning } = useToast();
  const vref = useRef(null);
  const [live, setLive] = useState(false);

  const start = async () => {
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: true,
      });
      s.getVideoTracks()[0].onended = () => stop();
      if (vref.current) vref.current.srcObject = s;
      await session.setStream(s, 'screen');
      setLive(true);
    } catch (e) {
      warning('Screen share cancelled', e.message || '');
    }
  };
  const stop = () => {
    const s = session.stream;
    s && s.getTracks().forEach((t) => t.stop());
    session.setStream(null);
    setLive(false);
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {!live ? (
          <button className={btnPrimary} onClick={start}>
            <MonitorUp className="w-3.5 h-3.5" /> Share screen / window / tab
          </button>
        ) : (
          <button className={btn} onClick={stop}>
            <Square className="w-3.5 h-3.5" /> Stop sharing
          </button>
        )}
      </div>
      <div className="bg-black rounded overflow-hidden" style={{ aspectRatio: '16 / 9' }}>
        <video ref={vref} autoPlay muted playsInline className="w-full h-full" />
      </div>
      <p className="text-[11px] font-mono text-secondary-token">
        Mirrors a window or tab live (PowerPoint with animations, any app). Best with up to ~6 TVs on a normal connection.
      </p>
    </div>
  );
}
