import React, { useState, useEffect, useRef, useReducer } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Copy, Check, Tv, Radio, ShieldCheck, X, UserCheck, Power } from 'lucide-react';
import LiveBroadcast from '../components/LiveBroadcast';
import { getRoomByCode, saveRoom, deleteRoom } from '../services/storageService';
import { HostSession } from '../lib/hostSession';
import { makeRoomCode, normalizeCode } from '../lib/signaling';
import { useToast } from '../context/ToastContext';

export default function ActiveRoom() {
  const { code: param } = useParams();
  const navigate = useNavigate();
  const { success, info, warning } = useToast();

  // /room/new creates a fresh room with a random code
  useEffect(() => {
    if (param === 'new') {
      const code = makeRoomCode();
      saveRoom({ code, name: 'AirDeck Room' });
      navigate(`/console/room/${code}`, { replace: true });
    }
  }, [param, navigate]);

  if (param === 'new') return null;
  return <Room code={normalizeCode(param)} {...{ navigate, success, info, warning }} />;
}

function Room({ code, navigate, success, info, warning }) {
  const [, force] = useReducer((n) => n + 1, 0);
  const [session, setSession] = useState(null);
  const [copied, setCopied] = useState(false);
  const [signal, setSignal] = useState(0);
  const [mbps, setMbps] = useState(0);
  const lastBytes = useRef(0);

  useEffect(() => {
    const room = getRoomByCode(code) || saveRoom({ code, name: 'AirDeck Room' });
    const s = new HostSession({ code, name: room.name || 'AirDeck Room' });
    s.onChange = () => force();
    s.onSignalStatus = (n) => setSignal(n);
    s.start();
    setSession(s);
    const t = setInterval(async () => {
      const b = await s.stats();
      setMbps(Math.max(0, ((b - lastBytes.current) * 8) / 2 / 1e6));
      lastBytes.current = b;
    }, 2000);
    return () => {
      clearInterval(t);
      s.stop();
    };
  }, [code]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      success('Copied', `Room code ${code} copied.`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      info('Room code', code);
    }
  };

  if (!session) return null;
  const devices = session.list();
  const online = devices.filter((d) => d.status === 'connected').length;
  const pending = devices.filter((d) => d.status === 'pending');

  return (
    <div className="min-h-screen flex flex-col bg-page text-primary-token pb-16 transition-colors">
      <div className="border-b border-hairline bg-surface/75 backdrop-blur-md sticky top-16 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to="/console"
              className="p-2 rounded bg-surface hover:bg-recessed text-secondary-token border border-hairline"
              title="Back to Console"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-semibold leading-tight">{session.name}</h1>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-mono uppercase tracking-[0.16em] border ${
                    signal > 0
                      ? 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/30'
                      : 'bg-[#F59E0B]/10 text-[#F59E0B] border-[#F59E0B]/30'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  {signal > 0 ? 'Room open' : 'Connecting...'}
                </span>
              </div>
              <p className="text-xs text-secondary-token font-mono mt-0.5">
                Enter this code in the AirDeck TV app
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            <button
              onClick={copy}
              className="flex items-center gap-2 px-4 py-2 rounded bg-surface hover:bg-recessed border border-brand-accent text-primary-token cursor-pointer"
            >
              <span className="tracking-[0.35em] tabular-nums font-bold text-xl font-mono">{code}</span>
              {copied ? <Check className="w-4 h-4 text-[#10B981]" /> : <Copy className="w-4 h-4 text-secondary-token" />}
            </button>
            <label className="flex items-center gap-2 text-xs font-mono cursor-pointer select-none">
              <input
                type="checkbox"
                checked={session.approval}
                onChange={(e) => session.setApproval(e.target.checked)}
              />
              <ShieldCheck className="w-3.5 h-3.5 text-brand-accent" />
              Approve each TV
            </label>
            <button
              onClick={() => {
                if (window.confirm('End this room? All TVs will disconnect.')) {
                  session.stop();
                  deleteRoom(code);
                  navigate('/console');
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium border border-rose-500 cursor-pointer"
            >
              <Power className="w-3.5 h-3.5" /> End room
            </button>
          </div>
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 flex-1 w-full">
        {signal === 0 && (
          <div className="mb-4 p-3 rounded border border-[#F59E0B]/40 text-xs font-mono text-[#F59E0B]">
            Connecting to the signaling service. If this stays here, check your internet.
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 space-y-6">
            <LiveBroadcast session={session} tick={devices.length} />
          </div>

          <div className="lg:col-span-4 space-y-4">
            {pending.length > 0 && (
              <div className="rounded border border-brand-accent bg-surface p-3 space-y-2">
                <p className="text-xs font-mono text-brand-accent">Waiting for approval ({pending.length})</p>
                {pending.map((d) => (
                  <div key={d.id} className="flex items-center justify-between gap-2">
                    <span className="text-sm truncate">{d.name}</span>
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => session.approve(d.id)}
                        className="px-2.5 py-1 rounded bg-[#10B981] text-black text-xs font-medium cursor-pointer flex items-center gap-1"
                      >
                        <UserCheck className="w-3 h-3" /> Allow
                      </button>
                      <button
                        onClick={() => session.deny(d.id)}
                        className="px-2.5 py-1 rounded border border-hairline text-xs cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded bg-surface border border-hairline overflow-hidden">
              <div className="p-4 border-b border-hairline bg-recessed/60">
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-sm">Connected TVs</h3>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-surface border border-hairline text-secondary-token">
                    {online}
                  </span>
                </div>
                <p className="text-xs text-secondary-token mt-0.5 font-mono">
                  Upload now: {mbps.toFixed(1)} Mbps
                </p>
              </div>
              <div className="p-3 space-y-2 max-h-[560px] overflow-y-auto">
                {devices.filter((d) => d.status !== 'pending').length === 0 && (
                  <p className="text-xs text-secondary-token p-3 text-center">
                    No TV yet. Open the AirDeck app on your TV and enter <b className="text-primary-token">{code}</b>.
                  </p>
                )}
                {devices
                  .filter((d) => d.status !== 'pending')
                  .map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-2 p-2.5 rounded border border-hairline">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Tv className="w-4 h-4 text-brand-accent shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm truncate">{d.name}</p>
                          <p className="text-[11px] font-mono text-secondary-token">
                            {d.status}
                            {d.rtt != null ? ` • ${d.rtt} ms` : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => session.kick(d.id)}
                        className="text-[11px] font-mono text-secondary-token hover:text-rose-400 cursor-pointer"
                      >
                        remove
                      </button>
                    </div>
                  ))}
              </div>
              <div className="p-3 border-t border-hairline text-[11px] font-mono text-secondary-token flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-[#10B981]" />
                Direct device-to-device (WebRTC)
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
