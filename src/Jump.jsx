import { useEffect, useRef, useState } from 'react';
import { api, countdown, hhmm, nextAt, returnTrip, ridesOf, routeDep, shortName, tripFromLeg, useAuth, useNow, usePoll } from './lib.js';
import { followConnection, legsOfRoute } from './connection.js';
import StopSearch from './StopSearch.jsx';
import Plan, { Planner, RouteCard } from './Plan.jsx';
import { Arrow, Down, Paws, Undo } from './icons.jsx';

export const TRIP_TTL = 48 * 3600; // Sprung setzt sich spätestens nach 48 h selbst zurück

const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
// Fahrplanzeit (HH:MM) als Zeitstempel in der Nähe der Echtzeit-Abfahrt.
export function planTs(trip) {
  let diff = toMin(hhmm(trip.ts)) - toMin(trip.plan);
  if (diff > 720) diff -= 1440;
  if (diff < -720) diff += 1440;
  return Math.floor(trip.ts / 60) * 60 - diff * 60;
}
// Suchzeit für Verbindungen: etwas vor Plan/Echtzeit, sonst fehlt die Fahrt, wenn sie früh abfährt.
const searchTs = (trip) => Math.min(planTs(trip), trip.ts) - 300;

const match = (routes, trip) => followConnection(routes, trip).route;

const t = (s) => s.rt ?? s.plan;

// Kopfkarte: oben Linie + Richtung (+ Zurücksetzen), darunter Ab/An mit der Zeit vorn (einzeilig) und der Countdown.
export function TripCard({ line, direction, from, dep, depPlan, to, arr, arrPlan, count, onReset }) {
  return (
    <div className="tripcard">
      <div className="tc-head">
        <span className="line sm">{line}</span>
        <span className="dir"><Arrow width="16" height="16" /><span>{direction}</span></span>
        {onReset && <button type="button" className="x reset" onClick={onReset} aria-label="Sprung zurücksetzen" title="Sprung zurücksetzen"><Undo /></button>}
      </div>
      <div className="tc-body">
        <span className="what">
          <span className="sub"><b>{hhmm(dep)}</b>{depPlan && <s>{depPlan}</s>} ab {from}</span>
          {to && arr && <span className="sub"><b>{hhmm(arr)}</b>{arrPlan && <s>{arrPlan}</s>} an {to}</span>}
        </span>
        {count && <span className="count"><small>in</small><b>{count.text}</b><small>{count.unit}</small></span>}
      </div>
    </div>
  );
}

export default function Jump({ trip, setTrip, onHome, onReset }) {
  const now = useNow();
  const [arrival, setArrival] = useState(null); // Ankunft am Ziel (aus der Verbindung), für die Kopfkarte
  useEffect(() => setArrival(null), [trip?.dest?.id]);
  if (!trip) return <Plan setTrip={setTrip} />;
  const dep = arrival?.dep || trip.ts; // Echtzeit-Abfahrt aus der Verbindung, sobald bekannt
  const c = countdown(dep, now);
  return (
    <section className="page">
      {trip.ret && <h2 className="sec">Rückweg</h2>}
      <TripCard line={trip.line} direction={trip.direction}
        from={shortName(trip.stopName)} dep={dep} depPlan={hhmm(dep) !== trip.plan && trip.plan}
        to={trip.dest && arrival && shortName(trip.dest.name)} arr={arrival && t(arrival)} arrPlan={arrival?.rt && hhmm(arrival.rt) !== hhmm(arrival.plan) && hhmm(arrival.plan)}
        count={!c.past && c} onReset={onReset} />

      <Contacts trip={trip} setTrip={setTrip} />

      {!trip.dest && <StopSearch label="Ziel auswählen" placeholder="Wohin? (auch mit Umstieg)" onPick={(s) => setTrip({ ...trip, dest: { id: s.id, name: s.name } })} />}

      {trip.dest
        ? <Journey key={`${trip.stopId}|${trip.plan}|${trip.dest.id}`} trip={trip} setTrip={setTrip} now={now} onArrival={setArrival} onClear={() => setTrip({ ...trip, dest: null, back: null })} />
        : <TripStops trip={trip} now={now} onPick={(s) => setTrip({ ...trip, dest: { id: s.id, name: s.name } })} />}

      <NotifyHint />
    </section>
  );
}

// Haltestellen der gewählten Fahrt: Verbindung bis zur Endhaltestelle (= Richtung) abfragen.
// Die Richtung ist nur ein Name („Bergisch Gladbach“): bis zu 4 passende Haltestellen probieren und die nehmen,
// bei der diese Fahrt am längsten bleibt (sonst steigt die beste Verbindung womöglich früh um und die Liste endet dort).
// Die gefundene Endhaltestelle wird gemerkt; danach reicht eine Abfrage pro Minute.
function TripStops({ trip, now, onPick }) {
  const [leg, setLeg] = useState(null);
  const [err, setErr] = useState('');
  const term = useRef(null);
  usePoll(async () => {
    try {
      const rideOf = async (id) => {
        const d = await api('/route', { from: trip.stopId, to: id, t: searchTs(trip) });
        const r = match(d.routes, trip);
        return r && r.legs.find((x) => x.type === 'ride');
      };
      let l;
      if (term.current) l = await rideOf(term.current);
      else {
        const cands = (await api('/stops', { q: trip.direction })).stops.filter((x) => x.id !== trip.stopId).slice(0, 4);
        if (!cands.length) throw new Error('Endhaltestelle unbekannt');
        const legs = await Promise.all(cands.map((c) => rideOf(c.id).catch(() => null)));
        let best = -1;
        legs.forEach((x, i) => { if (x && (best < 0 || x.stops.length > legs[best].stops.length)) best = i; });
        if (best >= 0) { l = legs[best]; term.current = cands[best].id; }
      }
      if (!l) throw new Error('Fahrt nicht gefunden');
      setLeg(l); setErr('');
    } catch (e) { setErr(e.message); }
  }, [trip.stopId, trip.line, trip.plan], { at: [7], stale: 60 });

  if (err && !leg) return <p className="banner">Haltestellen nicht verfügbar ({err}). Gib dein Ziel oben ein.</p>;
  if (!leg) return <p className="hint pad">Lade Haltestellen …</p>;
  return (
    <>
      <h2 className="sec">Haltestellen – tippe dein Ziel</h2>
      <StopList stops={leg.stops} now={now} onPick={(s, i) => i > 0 && onPick(s)} mark={(i) => (i === 0 ? 'Start' : null)} />
    </>
  );
}

// Haltestellen als Stepper: bereits befahrene oben gestapelt (antippen zum Aufklappen), danach die folgenden.
// Start (Einstieg) steht immer oben und ist nie wählbar; zählt nicht als „gefahren“.
function StopList({ stops, now, onPick, mark }) {
  const [open, setOpen] = useState(false);
  const passed = (s) => t(s) < now - 30;
  let e = 1; // Ende der gefahrenen Haltestellen (exklusiv), ohne Start und ohne letzte Haltestelle
  while (e < stops.length - 1 && passed(stops[e])) e++;
  const n = e - 1;
  const row = (s, i) => (
    <StopRow key={s.id + s.plan} s={s} now={now} passed={i < e} mark={mark?.(i)}
      onClick={onPick && i >= e ? () => onPick(s, i) : undefined} />
  );
  return (
    <ol className="stepper">
      {row(stops[0], 0)}
      {n > 0 && (open
        ? <>{stops.slice(1, e).map((s, j) => row(s, 1 + j))}<li className="fold"><button type="button" onClick={() => setOpen(false)}>Gefahrene Haltestellen einklappen</button></li></>
        : (
          <li className="stack">
            <i />{n > 1 && <i />}
            <button type="button" onClick={() => setOpen(true)} aria-expanded="false">
              <span><b>{n}</b> {n === 1 ? 'Haltestelle' : 'Haltestellen'} gefahren · bis {stops[e - 1].name}</span>
            </button>
          </li>
        ))}
      {stops.slice(e).map((s, j) => row(s, e + j))}
    </ol>
  );
}

function StopRow({ s, onClick, mark, passed }) {
  const late = s.rt && hhmm(s.rt) !== hhmm(s.plan);
  const Tag = onClick ? 'button' : 'div';
  return (
    <li className={`step${passed ? ' passed' : ''}${mark ? ' mark' : ''}`}>
      <Tag type={onClick ? 'button' : undefined} className="stoprow" onClick={onClick} disabled={passed || undefined}>
        <span className="tm"><b className={late ? 'late' : s.rt ? 'rt' : ''}>{hhmm(t(s))}</b>{late && <s>{hhmm(s.plan)}</s>}</span>
        <span className="nm">{s.name}{s.platform && <small> · Gleis {s.platform}</small>}</span>
        {mark && <span className="tag">{mark}</span>}
      </Tag>
    </li>
  );
}

function Journey({ trip, setTrip, now, onClear, onArrival }) {
  const [route, setRoute] = useState(null);
  const [showLegs, setShowLegs] = useState(false);
  const [otherFrom, setOtherFrom] = useState(false); // Rückweg von einer anderen Haltestelle planen
  const [err, setErr] = useState('');
  usePoll(() => {
    api('/route', { from: trip.stopId, to: trip.dest.id, t: searchTs(trip) })
      .then((d) => {
        const { route: r, running } = followConnection(d.routes, trip);
        if (!r) throw new Error('Diese Verbindung fährt nicht mehr');
        setRoute({ ...r, matched: running }); setErr('');
      })
      .catch((e) => setErr(e.message));
  }, [trip.stopId, trip.dest.id, trip.plan, trip.legs], { at: [5, 35] });
  useEffect(() => { if (route?.matched && !trip.legs) setTrip({ ...trip, legs: legsOfRoute(route) }); }, [route?.matched, !!trip.legs]); // eslint-disable-line react-hooks/exhaustive-deps

  const ridesAll = route?.legs.filter((l) => l.type === 'ride');
  const end = ridesAll?.at(-1)?.stops.at(-1), start = route?.matched ? ridesAll[0].stops[0] : null;
  useEffect(() => { onArrival(end ? { plan: end.plan, rt: end.rt, dep: start ? t(start) : null } : null); }, [end?.plan, end?.rt, start && t(start)]); // eslint-disable-line react-hooks/exhaustive-deps
  // Angekommen: vorab gewählte Rückfahrt wird der neue Sprung; der Rückweg selbst endet still (1 min nach Ankunft).
  const arrivedNow = !!end && now >= t(end);
  const over = !!end && now >= t(end) + 60;
  useEffect(() => { if (arrivedNow && trip.back && !trip.ret) setTrip(returnTrip(trip)); }, [arrivedNow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (over && trip.ret) setTrip(null); }, [over]); // eslint-disable-line react-hooks/exhaustive-deps

  if (err && !route) return <p className="banner">Keine Verbindung gefunden ({err}).</p>;
  if (!route) return <p className="hint pad">Suche Verbindung nach {shortName(trip.dest.name)} …</p>;

  const rides = route.legs.filter((l) => l.type === 'ride');
  const arrival = rides.at(-1).stops.at(-1);
  const arrived = now >= t(arrival);
  return (
    <>
      <div className="dest">
        <span>Ziel <b>{shortName(trip.dest.name)}</b> · {arrived ? 'angekommen' : 'an'} {hhmm(t(arrival))}{rides.length > 1 && ` · ${rides.length - 1}× umsteigen`}</span>
        <button type="button" className="x" onClick={onClear} aria-label="Ziel zurücknehmen" title="Ziel zurücknehmen"><Undo /></button>
      </div>
      {!route.matched && !arrived && <p className="banner">Diese Verbindung fährt nicht mehr ({trip.line} → {trip.direction}, {trip.plan}). Plane neu, wenn du sie nicht mehr erreichst.</p>}
      {arrived ? (
        <>
          <h2 className="sec">{shortName(trip.dest.name)} <Arrow width="14" height="14" /> {shortName(trip.stopName)}</h2>
          <p className="hint">Tippe die Bahn, mit der du zurückfährst – sie wird dein neuer Sprung und endet nach der Ankunft.</p>
          {rides.slice().reverse().map((l, i) => <ReturnList key={i} from={l.stops.at(-1)} title={i > 0} home={trip.stopId} now={now} arr={t(l.stops.at(-1))}
            onPick={(leg, r) => setTrip(tripFromLeg(leg, { id: trip.stopId, name: trip.stopName }, { invite: trip.invite || [], ret: true, legs: legsOfRoute(r) }))} />)}
          {otherFrom
            ? (
              <>
                <h2 className="sec">Von anderer Haltestelle zurück</h2>
                <div className="box backpick">
                  <Planner back fixedDest={{ id: trip.stopId, name: trip.stopName }} invite={trip.invite || []} setTrip={setTrip} onCancel={() => setOtherFrom(false)} />
                </div>
              </>
            )
            : <button type="button" className="ghost" onClick={() => setOtherFrom(true)}>Von anderer Haltestelle zurück</button>}
          <button type="button" className="ghost" onClick={() => setShowLegs((x) => !x)}>{showLegs ? 'Verlauf ausblenden' : 'Verlauf anzeigen'}</button>
          {showLegs && <Legs route={route} rides={rides} now={now} />}
        </>
      ) : (
        <>
          <Legs route={route} rides={rides} now={now} />
          {!trip.ret && <BackPicker trip={trip} setTrip={setTrip} arr={t(arrival)} now={now} />}
        </>
      )}
    </>
  );
}

// Rückfahrt vorab wählen: Bahnen vom Ziel zurück zum Start ab einer frei wählbaren Zeit (frühestens Ankunft).
function BackPicker({ trip, setTrip, arr, now }) {
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState(() => hhmm(arr));
  const [routes, setRoutes] = useState(null);
  const from = Math.max(/^\d\d:\d\d$/.test(time) ? nextAt(time) : arr, arr);
  useEffect(() => {
    if (!open || trip.back) return;
    let live = true;
    setRoutes(null);
    const tm = setTimeout(() => api('/route', { from: trip.dest.id, to: trip.stopId, t: from })
      .then((d) => live && setRoutes(d.routes.filter((r) => ridesOf(r).length && routeDep(r) >= from - 60).slice(0, 6)))
      .catch(() => live && setRoutes([])), 400);
    return () => { live = false; clearTimeout(tm); };
  }, [open, from, trip.dest.id, trip.stopId, !!trip.back]); // eslint-disable-line react-hooks/exhaustive-deps

  const b = trip.back;
  if (b) {
    return (
      <>
        <h2 className="sec">Rückfahrt</h2>
        <div className="dest">
          <span className="bl"><span className="line sm">{b.line}</span><span>{b.direction} · ab {shortName(b.stopName)} <b>{hhmm(b.ts)}</b>{hhmm(b.ts) !== b.plan && <s> {b.plan}</s>}</span></span>
          <button type="button" className="x" onClick={() => setTrip({ ...trip, back: null })} aria-label="Rückfahrt zurücknehmen" title="Rückfahrt zurücknehmen"><Undo /></button>
        </div>
        <p className="hint">Wird nach der Ankunft automatisch dein neuer Sprung und endet, wenn du wieder in {shortName(trip.stopName)} bist.</p>
      </>
    );
  }
  if (!open) return <button type="button" className="ghost" onClick={() => setOpen(true)}>Rückfahrt vorab wählen</button>;
  return (
    <>
      <h2 className="sec">Rückfahrt wählen</h2>
      <div className="box backpick">
        <label className="field">
          <span>Abfahrt frühestens (Ankunft {hhmm(arr)})</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        {!routes && <p className="hint">Suche Bahnen zurück nach {shortName(trip.stopName)} …</p>}
        {routes && !routes.length && <p className="hint">Keine Rückfahrt gefunden.</p>}
        {routes?.length > 0 && (
          <ul className="cards compact">
            {routes.map((r, i) => {
              const l = ridesOf(r)[0];
              const { stopId, stopName, line, direction, platform, plan, ts } = tripFromLeg(l, null);
              return <RouteCard key={i} r={r} now={now} onClick={() => setTrip({ ...trip, back: { stopId, stopName, line, direction, platform, plan, ts, legs: legsOfRoute(r) } })} />;
            })}
          </ul>
        )}
        <button type="button" className="ghost" onClick={() => setOpen(false)}>Abbrechen</button>
      </div>
    </>
  );
}

function Legs({ route, rides, now }) {
  return route.legs.map((l, i) => l.type === 'walk'
    ? <p key={i} className="walk" aria-label="Fußweg"><Paws />{l.minutes ? ` ${l.minutes} min` : ''}</p>
    : (
      <div key={i} className="leg">
        <h2 className="sec"><span className="line sm">{l.line}</span> {l.direction}</h2>
        <StopList stops={l.stops} now={now}
          mark={(j) => (j === 0 ? (i === 0 ? 'Start' : 'Einstieg') : j === l.stops.length - 1 ? (l === rides.at(-1) ? 'Ausstieg' : 'Umstieg') : null)} />
      </div>
    ));
}

// Bahnen zurück ab Ausstiegs- und Umstiegshaltestelle (erst nach der Ankunft am Ziel).
// Rückfahrten ab Ziel (ohne Überschrift) und ab Umstiegshaltestellen (mit „ab …“).
function ReturnList({ from, title, home, now, arr, onPick }) {
  const [routes, setRoutes] = useState(null);
  usePoll(() => {
    api('/route', { from: from.id, to: home, t: Math.floor(Math.max(arr, Date.now() / 1000)) })
      .then((d) => setRoutes(d.routes)).catch(() => setRoutes((r) => r || []));
  }, [from.id, home], { at: [10], stale: 60 });
  return <div className="ret">{title && <h3>ab {from.name}</h3>}<ReturnRows routes={routes} now={now} onPick={onPick} /></div>;
}

function ReturnRows({ routes, now, onPick }) {
  if (!routes) return <p className="hint">Lade Rückfahrten …</p>;
  const list = routes.map((r) => ({ r, l: r.legs.find((x) => x.type === 'ride') })).filter(({ l }) => l && t(l.stops[0]) > now - 20).slice(0, 4);
  if (!list.length) return <p className="hint">Keine Rückfahrt gefunden.</p>;
  return (
    <ul className="cards compact">
      {list.map(({ r, l }, i) => {
        const s = l.stops[0], c = countdown(t(s), now, i === 0), last = r.legs.filter((x) => x.type === 'ride').at(-1).stops.at(-1);
        const late = s.rt && hhmm(s.rt) !== hhmm(s.plan);
        return (
          <li key={i}>
            <button type="button" className="card" onClick={() => onPick(l, r)}>
              <span className="line">{l.line}</span>
              <span className="what">
                <span className="dir">{l.direction}</span>
                <span className="times"><b className={late ? 'late' : s.rt ? 'rt' : ''}>{hhmm(t(s))}</b>{late && <s>{hhmm(s.plan)}</s>}<small>an {hhmm(t(last))}</small></span>
              </span>
              <span className="count">{!c.past && <small>in</small>}<b>{c.text}</b>{c.unit && <small>{c.unit}</small>}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// Kontakte (bestätigt, nur angemeldet): einmal laden, für die Zeile oben und den Hinweis unten.
let contactsCache = null;
function useContacts() {
  const auth = useAuth();
  const [contacts, setContacts] = useState(auth ? contactsCache : []);
  useEffect(() => {
    if (!auth) { setContacts([]); return; }
    api('/me').then((d) => { contactsCache = d.contacts; setContacts(d.contacts); }).catch(() => setContacts((c) => c || []));
  }, [auth]);
  return { auth, contacts };
}

// Kontakte einladen: kompakte Zeile über den Haltestellen, antippen klappt die Auswahl auf.
function Contacts({ trip, setTrip }) {
  const { contacts } = useContacts();
  const [open, setOpen] = useState(false);
  if (!contacts?.length) return null;
  const invite = trip.invite || [];
  const toggle = (e) => setTrip({ ...trip, invite: invite.includes(e) ? invite.filter((x) => x !== e) : [...invite, e] });
  const names = contacts.filter((c) => invite.includes(c.email)).map((c) => (c.name || c.email).split(' ')[0]);
  return (
    <div className="box contacts">
      <button type="button" className="contacts-row" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
        <span>Kontakte einladen{names.length > 0 && <> · <b>{names.join(', ')}</b></>}</span>
        <Down className={open ? 'flip' : ''} />
      </button>
      {open && (
        <>
          <p className="hint">Sie bekommen Abfahrt, Verspätung und Ankunft und können die Fahrt mitverfolgen.</p>
          {contacts.map((c) => (
            <label key={c.email} className="check">
              <input type="checkbox" checked={invite.includes(c.email)} onChange={() => toggle(c.email)} />
              <span>{c.name || c.email}{!c.devices && <small> · noch keine App</small>}</span>
            </label>
          ))}
        </>
      )}
    </div>
  );
}

// Hinweis unten, wenn Benachrichtigungen oder Kontakte noch fehlen.
function NotifyHint() {
  const { auth, contacts } = useContacts();
  if (!auth) return <p className="hint small">Für Benachrichtigungen (Countdown, Kontakte) in den Einstellungen mit Google anmelden.</p>;
  if (contacts && !contacts.length) return <p className="hint small">Kontakte, die deine Fahrt verfolgen können, fügst du in den Einstellungen hinzu.</p>;
  return null;
}
