import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { api, countdown, hhmm, nextAt, nowS, ridesOf, routeArr, routeDep, shortName, tOf, topDests, tripFromLeg, useNow, useStored } from './lib.js';
import { legsOfRoute } from './connection.js';
import { isUnderWay, lastDepartedFirst, onBoardSearchTimes, sinceDeparture } from './onboard.js';
import StopSearch from './StopSearch.jsx';
import { Paws, Undo } from './icons.jsx';

// Leerer Sprung: planen.
export default function Plan({ setTrip }) {
  return (
    <section className="page">
      <h1>Sprung planen</h1>
      <Planner setTrip={setTrip} />
      <p className="hint small">Nur schauen, wann die Bahn kommt? Das geht im Haus – eine Bahn antippen startet den Sprung auch von dort.</p>
    </section>
  );
}


// Dieselbe Bahn ab mehreren Haltestellen (gleiche Linie, Richtung, gleicher Ausstieg der ersten Fahrt) nur einmal:
// frühere Ankunft, dann weniger Umstiege, dann die Haltestelle weiter oben im Haus (= Priorität).
function dedupe(all, keep) {
  const best = new Map();
  const better = (r, o) => routeArr(r) - routeArr(o) || ridesOf(r).length - ridesOf(o).length || r.prio - o.prio;
  all.forEach((x, oi) => {
    if (x.status !== 'fulfilled') return;
    for (const raw of x.value.routes) {
      const l = ridesOf(raw)[0];
      if (!l || !keep(raw)) continue;
      const r = { ...raw, prio: oi, alts: [] };
      const end = l.stops.at(-1);
      const k = `${l.line}|${l.direction}|${end.id}|${end.plan}`;
      const o = best.get(k);
      if (!o) { best.set(k, r); continue; }
      const [win, lose] = better(r, o) < 0 ? [r, o] : [o, r];
      const ls = ridesOf(lose)[0].stops[0];
      win.alts = [...new Set([...win.alts, ...lose.alts, ls.id !== ridesOf(win)[0].stops[0].id ? shortName(ls.name).replace(/\s*\([^)]*\)$/, '') : null].filter(Boolean))];
      best.set(k, win);
    }
  });
  return [...best.values()];
}

// Von (Haus-Haltestellen als Chips, gemerkt je Ziel, plus eine beliebige) → Ziel, Ankunft bis / Abfahrt ab.
// back: Rückweg zu fixedDest (Haus-Chips aus, Suche offen, Abfahrt jetzt); der Sprung endet still nach der Ankunft.
export function Planner({ setTrip, fixedDest, back = false, invite = [], onCancel }) {
  const [stops, setStops] = useStored('stops', []);
  const [offByDest, setOffByDest] = useStored('planOff', {}); // Ziel-ID → abgewählte Haus-Haltestellen
  const [destSel, setDest] = useState(null);
  const dest = fixedDest || destSel;
  const haus = stops.filter((s) => s.id !== dest?.id);
  const [lastOff, setLastOff] = useStored('planOffLast', []); // zuletzt gewählte Auswahl (gilt, solange das Ziel keine eigene hat)
  const [off, setOff] = useState(() => (back ? stops.map((s) => s.id) : lastOff));
  const [extra, setExtra] = useState(null); // beliebige Start-Haltestelle („Andere …“)
  const [picking, setPicking] = useState(back || !stops.length);
  // Standard: ab jetzt, früheste Ankunft. „Abfahrt ab …“ / „Ankunft bis …“ als Chips, die direkt die Uhrzeit-Auswahl öffnen.
  const [mode, setMode] = useState('dep'); // 'arr' = Ankunft bis, 'dep' = Abfahrt ab
  const [time, setTime] = useState(null); // null = jetzt (nur bei Abfahrt ab)
  const [sort, setSort] = useStored('planSort', 'best'); // 'best' = späteste Abfahrt (arr) / früheste Ankunft (dep), 'few' = wenigste Umstiege
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const now = useNow();
  const onBoard = mode === 'board';
  const target = time ? nextAt(time, now) : now;
  const tomorrow = time && target - now > 20 * 3600;

  // Gemerkte Auswahl für dieses Ziel übernehmen, sonst die zuletzt gewählte behalten.
  useLayoutEffect(() => {
    if (!dest || back) return;
    if (offByDest[dest.id]) setOff(offByDest[dest.id]);
  }, [dest?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (id) => {
    const next = off.includes(id) ? off.filter((x) => x !== id) : [...off, id];
    setOff(next);
    if (back) return;
    setLastOff(next);
    if (dest) setOffByDest((m) => ({ ...m, [dest.id]: next }));
  };

  const origins = [...haus.filter((s) => !off.includes(s.id)), ...(extra && extra.id !== dest?.id && !stops.some((s) => s.id === extra.id && !off.includes(s.id)) ? [extra] : [])];
  const okey = origins.map((s) => s.id).join(',');

  useEffect(() => {
    if (!dest || !okey) { setRes(null); return; }
    let live = true;
    setRes(null); setErr('');
    const tm = setTimeout(async () => {
      if (mode === 'board') {
        const from = nowS();
        const all = await Promise.allSettled(origins.flatMap((s) => onBoardSearchTimes(from).map((t) => api('/route', { from: s.id, to: dest.id, t }))));
        if (!live) return;
        if (all.every((x) => x.status === 'rejected')) setErr(all[0]?.reason?.message || 'keine Verbindung');
        setRes(dedupe(all, (r) => isUnderWay(r, nowS())));
        return;
      }
      const T = time ? nextAt(time) : Math.floor(nowS());
      const notGone = (r) => routeDep(r) >= nowS() - 60;
      const fetchAll = (arr, t) => Promise.allSettled(origins.map((s) => api('/route', { from: s.id, to: dest.id, t, arr: arr ? 1 : null })));
      let all = await fetchAll(mode === 'arr', T);
      if (!live) return;
      if (all.every((x) => x.status === 'rejected')) { setErr(all[0]?.reason?.message || 'keine Verbindung'); setRes([]); return; }
      let found = dedupe(all, (r) => notGone(r) && (mode === 'arr' ? routeArr(r) <= T + 60 : routeDep(r) >= T - 60));
      // Ankunft bis: schafft keine Bahn mehr die Zeit (Fahrt länger als bis dahin), die nächsten ab jetzt zeigen.
      if (mode === 'arr' && !found.length) {
        all = await fetchAll(false, Math.floor(nowS()));
        if (!live) return;
        found = dedupe(all, notGone).map((r) => ({ ...r, tooLate: true }));
      }
      setRes(found);
    }, 400);
    return () => { live = false; clearTimeout(tm); };
  }, [dest?.id, okey, time, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => {
    if (!res) return null;
    if (mode === 'board') return res.slice().sort(lastDepartedFirst);
    const tooLate = res[0]?.tooLate;
    const first = mode === 'arr' && !tooLate ? (a, b) => routeDep(b) - routeDep(a) : (a, b) => routeArr(a) - routeArr(b) || routeDep(b) - routeDep(a);
    return res.slice().sort(sort === 'few' ? (a, b) => ridesOf(a).length - ridesOf(b).length || first(a, b) : first);
  }, [res, sort, mode]);
  const shown = onBoard ? list?.filter((r) => isUnderWay(r, now)) : list?.filter((r) => routeDep(r) >= now - 30).slice(0, 8);

  const pickTime = (m, v) => { if (!v) return; setMode(m); setTime(v); };
  const timeNow = () => { setMode('dep'); setTime(null); };
  const alreadyOnBoard = () => { setMode('board'); setTime(null); };
  // Gewählte Uhrzeit gerade vorbei (würde auf morgen springen): zurück auf „Jetzt“.
  const justPassed = time && target - now > 23 * 3600;
  useEffect(() => { if (justPassed) timeNow(); }, [justPassed]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ankunft bis: Standard = früheste mögliche Ankunft der gezeigten Verbindungen (mit Ziel).
  const earliest = dest && mode === 'dep' && shown?.length ? hhmm(Math.min(...shown.map(routeArr))) : '';
  const extraSaved = extra && stops.some((s) => s.id === extra.id);
  const frequent = useMemo(() => (fixedDest ? [] : topDests(3, stops.map((s) => s.id))), [fixedDest, stops, destSel]); // häufigste Ziele, ohne Haus-Haltestellen

  return (
    <div className="planner">
      <div className="lbl">Von</div>
      <div className="chips">
        {haus.map((s) => (
          <button key={s.id} type="button" className={`chip${off.includes(s.id) ? '' : ' on'}`} aria-pressed={!off.includes(s.id)} onClick={() => toggle(s.id)}>
            {off.includes(s.id) ? '' : '✓ '}{shortName(s.name)}
          </button>
        ))}
        {extra && !extraSaved && (
          <button type="button" className="chip on" onClick={() => setExtra(null)} title="Entfernen">{shortName(extra.name)} ✕</button>
        )}
        {!picking && <button type="button" className="chip add" onClick={() => setPicking(true)}>+ Andere …</button>}
      </div>
      {picking && (
        <StopSearch placeholder={back ? 'Wo bist du gerade?' : 'Andere Start-Haltestelle'} autoFocus={back || stops.length > 0}
          onPick={(s) => {
            const h = stops.find((x) => x.id === s.id);
            if (h) { if (off.includes(h.id)) toggle(h.id); } else setExtra({ id: s.id, name: s.name });
            setPicking(false);
          }} />
      )}
      {extra && !extraSaved && (
        <button type="button" className="link" onClick={() => setStops((l) => (l.some((x) => x.id === extra.id) ? l : [...l, { id: extra.id, name: extra.name }]))}>
          + {shortName(extra.name)} zu Haus hinzufügen
        </button>
      )}

      <div className="lbl">Nach</div>
      {fixedDest
        ? <div className="dest"><b>{shortName(fixedDest.name)}</b></div>
        : destSel
          ? (
            <button type="button" className="dest card-btn" onClick={() => setDest(null)} title="Ziel zurücksetzen">
              <b>{shortName(destSel.name)}</b><span className="x" aria-hidden="true"><Undo /></span>
            </button>
          )
          : (
            <>
              <StopSearch placeholder="Ziel-Haltestelle" onPick={(s) => setDest({ id: s.id, name: s.name })} />
              {frequent.length > 0 && (
                <div className="chips freq">
                  {frequent.map((d) => <button key={d.id} type="button" className="chip" onClick={() => setDest({ id: d.id, name: d.name })}>{shortName(d.name)}</button>)}
                </div>
              )}
            </>
          )}

      <div className="lbl">Wann</div>
      <div className="chips" role="group" aria-label="Zeit">
        <button type="button" className={`chip${time || onBoard ? '' : ' on'}`} aria-pressed={!time && !onBoard} onClick={timeNow}>{time || onBoard ? '' : '✓ '}Jetzt</button>
        <button type="button" className={`chip${onBoard ? ' on' : ''}`} aria-pressed={onBoard} onClick={alreadyOnBoard}>{onBoard ? '✓ ' : ''}Bin schon drin</button>
        {[['dep', 'Abfahrt ab'], ['arr', 'Ankunft bis']].map(([m, txt]) => {
          const on = time && mode === m;
          return (
            // Antippen öffnet direkt die Uhrzeit-Auswahl des Handys.
            <label key={m} className={`chip timechip${on ? ' on' : ' add'}`}>
              {on ? <>✓ {txt} {time}{tomorrow && ' (morgen)'}</> : `${txt} …`}
              <input type="time" value={on ? time : m === 'arr' ? earliest : ''} onClick={() => !on && m === 'arr' && earliest && pickTime('arr', earliest)}
                onChange={(e) => pickTime(m, e.target.value)} aria-label={`${txt}: Uhrzeit wählen`} />
            </label>
          );
        })}
      </div>

      {dest && !origins.length && <p className="hint">Wähle mindestens eine Start-Haltestelle.</p>}
      {dest && origins.length > 0 && (
        <>
          {!onBoard && <div className="seg sort" role="group" aria-label="Sortierung">
            <button type="button" className={sort !== 'few' ? 'on' : ''} onClick={() => setSort('best')}>{mode === 'arr' ? 'Späteste Abfahrt' : 'Früheste Ankunft'}</button>
            <button type="button" className={sort === 'few' ? 'on' : ''} onClick={() => setSort('few')}>Wenigste Umstiege</button>
          </div>}
          {!list && <p className="hint pad">Suche Verbindungen ab {origins.length === 1 ? shortName(origins[0].name) : `${origins.length} Haltestellen`} …</p>}
          {list && !shown.length && <p className="banner">{onBoard ? 'Keine Bahn unterwegs, die in den letzten 30 min abgefahren ist' : 'Keine Verbindung gefunden'}{err && ` (${err})`}.</p>}
          {shown?.[0]?.tooLate && <p className="banner">Bis {time} schaffst du es nicht mehr. Früheste Ankunft: <b>{hhmm(Math.min(...shown.map(routeArr)))}</b>.</p>}
          {shown?.length > 0 && (
            <ul className={`cards${back ? ' compact' : ''}`}>
              {shown.map((r, i) => (
                <RouteCard key={i} r={r} now={now} left={onBoard} onClick={() => setTrip(tripFromLeg(ridesOf(r)[0], dest, { legs: legsOfRoute(r), ...(back ? { ret: true, invite } : {}) }))} />
              ))}
            </ul>
          )}
        </>
      )}
      {onCancel && <button type="button" className="ghost" onClick={onCancel}>Abbrechen</button>}
    </div>
  );
}

const dur = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

export function RouteCard({ r, now, onClick, sel, left }) {
  const rides = ridesOf(r), l = rides[0], s = l.stops[0];
  const late = s.rt && hhmm(s.rt) !== hhmm(s.plan);
  const c = left ? sinceDeparture(tOf(s), now) : countdown(tOf(s), now, false);
  const prefix = left ? c.prefix : !c.past && 'in';
  const walk = r.legs[0].type === 'walk' ? r.legs[0] : null; // Fußweg zur ersten Haltestelle
  return (
    <li>
      <button type="button" className={`card${left ? ' left' : ''}${sel ? ' sel' : ''}`} onClick={onClick}>
        <span className="line">{l.line}</span>
        <span className="what">
          <span className="dir">{walk && <span className="steps"><Paws />{walk.minutes ? ` ${walk.minutes} min` : ''} · </span>}ab {shortName(s.name)}{s.platform && ` · Gleis ${s.platform}`}{r.alts?.length > 0 && ` (auch ${r.alts.join(', ')})`}</span>
          <span className="times">
            <b className={late ? 'late' : s.rt ? 'rt' : ''}>{hhmm(tOf(s))}</b>{late && <s>{hhmm(s.plan)}</s>}
            <small>an {hhmm(routeArr(r))} · {dur(routeArr(r) - tOf(s))} · {rides.length > 1 ? `${rides.length - 1}× umsteigen` : 'direkt'}</small>
          </span>
        </span>
        <span className="count">{prefix && <small>{prefix}</small>}<b>{c.text}</b>{c.unit && <small>{c.unit}</small>}</span>
      </button>
    </li>
  );
}
