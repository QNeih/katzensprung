import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Home from './Home.jsx';
import Jump, { TRIP_TTL } from './Jump.jsx';
import Settings from './Settings.jsx';
import Follow from './Follow.jsx';
import Bubble from './Bubble.jsx';
import { GearCat, HomeCat, JumpCat } from './icons.jsx';
import { applyUpdate, nowS, recordDest, registerExistingPush, syncTrip, useAuth, useStored, useUpdate } from './lib.js';
import './styles.css';

function App() {
  const [tab, setTab] = useStored('tab', 'home');
  const [trip, setTripLocal] = useStored('trip', null);
  const [settings, setSettings] = useStored('settings', { accent: 'green', dark: true, v: 2 });
  // Jede Änderung am Sprung auch an den Worker (Benachrichtigungen), wenn angemeldet.
  const setTripRaw = (next) => { if (next) setUndo(null); setTripLocal((old) => { let n = typeof next === 'function' ? next(old) : next; if (n) n = { ...n, countdown: true }; if (n?.dest && !n.ret && n.dest.id !== old?.dest?.id) recordDest(n.dest); syncTrip(n); return n; }); };

  // v2: dunkles Design ist Standard (auch für Geräte, die die alte Voreinstellung gespeichert haben).
  useEffect(() => { if (settings.v !== 2) setSettings((s) => ({ ...s, dark: true, v: 2 })); }, [settings.v, setSettings]);
  // Fahrt eines Kontakts mitverfolgen (aus dessen Benachrichtigung: ?follow=<email>)
  const [follow, setFollow] = useState(null);
  const token = useAuth()?.token;
  useEffect(() => { if (token) registerExistingPush(); }, [token]);
  // Tab aus einer angetippten Benachrichtigung (?tab=jump oder Nachricht vom Service Worker).
  useEffect(() => {
    const sp = new URLSearchParams(location.search), q = sp.get('tab'), fo = sp.get('follow');
    if (q) setTab(q);
    if (fo) setFollow(fo);
    if (q || fo) history.replaceState(null, '', location.pathname);
    const f = (e) => { if (e.data?.pushChanged) registerExistingPush(); else if (e.data?.follow) setFollow(e.data.follow); else if (e.data?.tab) setTab(e.data.tab); };
    navigator.serviceWorker?.addEventListener('message', f);
    return () => navigator.serviceWorker?.removeEventListener('message', f);
  }, [setTab]);
  const [, force] = useState(0);
  const update = useUpdate();

  // Sprung nach 48 h verwerfen (auch beim Start, falls die App so lange zu war).
  const expired = trip && nowS() - trip.selectedAt > TRIP_TTL;
  useEffect(() => { if (expired) setTripLocal(null); }, [expired, setTripLocal]);
  useEffect(() => { const i = setInterval(() => force((x) => x + 1), 60000); return () => clearInterval(i); }, []);

  useEffect(() => {
    const r = document.documentElement;
    r.classList.toggle('dark', !!settings.dark);
    r.dataset.accent = settings.accent || 'green';
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(r).getPropertyValue('--bg').trim();
  }, [settings]);

  // Sprung beenden (Karte oder Knopf unten): einige Sekunden rückgängig machbar; aus dem Haus gewählt → zurück ins Haus.
  const [undo, setUndo] = useState(null);
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 6000); return () => clearTimeout(t); }, [undo]);
  const resetTrip = () => { if (!trip) return; setUndo(trip); setTripRaw(null); if (trip.src === 'home') setTab('home'); };
  const undoReset = () => { const t = undo; setUndo(null); if (t) { setTripLocal(t); syncTrip(t); setTab('jump'); } }; // direkt, damit das Ziel nicht doppelt gezählt wird

  const pickTrip = ({ stop, dep }) => {
    setTripRaw({ src: 'home', stopId: stop.id, stopName: stop.name, line: dep.line, direction: dep.direction, platform: dep.platform, plan: dep.plan, ts: dep.ts, selectedAt: Math.floor(nowS()), dest: null, countdown: true, invite: [] });
    setTab('jump');
  };

  const tabs = [
    { id: 'home', label: 'Haltestelle', Icon: HomeCat },
    { id: 'jump', label: 'Sprung', Icon: JumpCat, dot: !!trip && !expired },
    { id: 'settings', label: 'Einstellungen', Icon: GearCat },
  ];
  return (
    <>
      <main>
        {tab === 'home' && <Home onPickTrip={pickTrip} trip={expired ? null : trip} />}
        {tab === 'jump' && <Jump trip={expired ? null : trip} setTrip={setTripRaw} onHome={() => setTab('home')} onReset={resetTrip} />}
        {tab === 'settings' && <Settings settings={settings} setSettings={setSettings} />}
      </main>
      {!follow && <Bubble onOpen={setFollow} />}
      {follow && <Follow owner={follow} onClose={() => setFollow(null)} />}
      {undo && (
        <div className="update" role="status">
          <span>Sprung beendet</span>
          <button type="button" onClick={undoReset}>Rückgängig</button>
        </div>
      )}
      {update && !undo && (
        <div className="update" role="status">
          <span>Neue Version verfügbar</span>
          <button type="button" onClick={applyUpdate}>Aktualisieren</button>
        </div>
      )}
      <nav className="tabbar">
        {tabs.map(({ id, label, Icon, dot }) => (
          <button key={id} type="button" className={tab === id ? 'on' : ''} onClick={() => setTab(id)} aria-label={label} aria-current={tab === id ? 'page' : undefined}>
            <span className="ic"><Icon />{dot && <i className="dot" />}</span>
          </button>
        ))}
      </nav>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('sw.js').catch(() => {});
