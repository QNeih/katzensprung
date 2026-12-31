import { useEffect, useRef, useState } from 'react';
import { api, countdown, getAuth, hhmm, nowS, read, shortName, tripFromLeg, useAuth, useNow, usePoll, write } from './lib.js';
import { pickReturn, settleArrival, withDestination } from './arrival.js';
import { findConnection, followConnection, inTurn, isUnknown, legsOfRoute, mergeSeen, sightAtPick } from './connection.js';
import { planTs } from './notifications.js';
import StopSearch from './StopSearch.jsx';
import { collapsedCount } from './stops.js';
import Plan, { Planner } from './Plan.jsx';
import { Arrow, Down, Paws, Undo } from './icons.jsx';

export const TRIP_TTL = 48 * 3600; // Sprung setzt sich spätestens nach 48 h selbst zurück

// Suchzeit für Verbindungen: etwas vor Plan/Echtzeit, sonst fehlt die Fahrt, wenn sie früh abfährt.
const searchTs = (trip) => Math.min(planTs(trip), trip.ts) - 300;

const match = (routes, trip) => { const f = followConnection(routes, trip); return f.running ? f.route : null; };

const t = (s) => s.rt ?? s.plan;

// Kopfkarte: oben Linie + Richtung (+ Zurücksetzen), darunter Ab/An mit der Zeit vorn (einzeilig) und der Countdown.
export function TripCard({ line, direction, from, dep, depPlan, to, arr, arrPlan, count, onReset, onBack }) {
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
      {onBack && <button type="button" className="ghost" onClick={onBack}>Rückweg</button>}
    </div>
  );
}

export default function Jump({ trip, setTrip, onHome, onReset }) {
  const now = useNow();
  const [arrival, setArrival] = useState(null); // Ankunft am Ziel (aus der Verbindung), für die Kopfkarte
  const [backOpen, setBackOpen] = useState(false);
  useEffect(() => setArrival(null), [trip?.dest?.id]);
  useEffect(() => setBackOpen(false), [trip?.stopId, trip?.plan, trip?.dest?.id]);
  if (!trip) return <Plan setTrip={setTrip} />;
  const dep = arrival?.dep || trip.ts; // Echtzeit-Abfahrt aus der Verbindung, sobald bekannt
  const c = countdown(dep, now);
  const finished = !!arrival && now >= t(arrival);
  const pickDest = (s) => setTrip(withDestination(trip, { id: s.id, name: s.name }));
  return (
    <section className="page">
      {trip.ret && <h2 className="sec">Rückweg</h2>}
      <TripCard line={trip.line} direction={trip.direction}
        from={shortName(trip.stopName)} dep={dep} depPlan={hhmm(dep) !== trip.plan && trip.plan}
        to={trip.dest && arrival && shortName(trip.dest.name)} arr={arrival && t(arrival)} arrPlan={arrival?.rt && hhmm(arrival.rt) !== hhmm(arrival.plan) && hhmm(arrival.plan)}
        count={!c.past && c} onReset={onReset} onBack={trip.dest && !trip.ret && arrival ? () => setBackOpen((x) => !x) : undefined} />

      {!finished && <Contacts trip={trip} setTrip={setTrip} />}

      {!trip.dest && <StopSearch label="Ziel auswählen" placeholder="Wohin? (auch mit Umstieg)" onPick={pickDest} />}

      {trip.dest
        ? <Journey key={`${trip.stopId}|${trip.plan}|${trip.dest.id}`} trip={trip} setTrip={setTrip} now={now} onArrival={setArrival} backOpen={backOpen} onCloseBack={() => setBackOpen(false)} onClear={() => setTrip(withDestination(trip, null))} />
        : <TripStops trip={trip} now={now} onPick={pickDest} />}

      {!finished && <NotifyHint />}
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

function StopList({ stops, now, onPick, mark, arrived }) {
  const [open, setOpen] = useState(false);
  const e = collapsedCount(stops.map(t), now, !!arrived);
  const row = (s, i) => (
    <StopRow key={s.id + s.plan} s={s} now={now} passed={i < e} mark={mark?.(i, stops.length)}
      onClick={onPick && i >= e ? () => onPick(s, i) : undefined} />
  );
  return (
    <ol className="stepper">
      {e > 0 && (open
        ? <>{stops.slice(0, e).map((s, j) => row(s, j))}<li className="fold"><button type="button" onClick={() => setOpen(false)}>Gefahrene Haltestellen einklappen</button></li></>
        : (
          <li className="stack">
            <i />{e > 1 && <i />}
            <button type="button" onClick={() => setOpen(true)} aria-expanded="false">
              <span><b>{e}</b> {e === 1 ? 'Haltestelle' : 'Haltestellen'} gefahren · bis {stops[e - 1].name}</span>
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

const ROUTE_TIMEOUT = 10000;
const WORKER_SEEN_TIMEOUT = 3000;

const tripKey = (trip) => `${trip.selectedAt}|${trip.dest.id}`;

async function lastSeen(trip) {
  const answer = trip.legs && getAuth()?.token ? await api('/trip', {}, { timeout: WORKER_SEEN_TIMEOUT }).catch(() => null) : null;
  const sighted = read('sighted', null);
  return mergeSeen(sighted?.trip === tripKey(trip) ? sighted.seen : sightAtPick(trip), trip, answer);
}

function Journey({ trip, setTrip, now, onClear, onArrival, backOpen, onCloseBack }) {
  const [route, setRoute] = useState(null);
  const [err, setErr] = useState('');
  const [checkInTurn] = useState(inTurn);
  const shownTrip = useRef(null);
  const key = tripKey(trip);
  useEffect(() => { shownTrip.current = key; return () => { shownTrip.current = null; }; }, [key]);
  const check = async () => {
    const outdated = () => shownTrip.current !== key;
    if (outdated()) return;
    try {
      const seen = await lastSeen(trip);
      const search = ({ from = trip.stopId, to = trip.dest.id, t }) => api('/route', { from, to, t }, { timeout: ROUTE_TIMEOUT }).then((d) => d.routes);
      const found = await findConnection(search, trip, searchTs(trip), { seen, now: nowS() });
      if (outdated()) return;
      const { route: r, running, gone } = found;
      if (trip.legs) write('sighted', { trip: key, seen: found.seen });
      if (!r) throw new Error('Keine passende Verbindung');
      setRoute((shown) => (isUnknown(found) && shown ? { ...shown, gone } : { ...r, matched: running, gone })); setErr('');
    } catch (e) { if (!outdated()) setErr(e.message); }
  };
  usePoll(() => checkInTurn(check), [trip.stopId, trip.dest.id, trip.plan, trip.legs], { at: [5, 35] });
  useEffect(() => { if (route?.matched && !trip.legs) setTrip({ ...trip, legs: legsOfRoute(route) }); }, [route?.matched, !!trip.legs]);

  const ridesAll = route?.legs.filter((l) => l.type === 'ride');
  const end = ridesAll?.at(-1)?.stops.at(-1), start = route?.matched ? ridesAll[0].stops[0] : null;
  useEffect(() => { onArrival(end ? { plan: end.plan, rt: end.rt, dep: start ? t(start) : null } : null); }, [end?.plan, end?.rt, start && t(start)]);
  const arrivedNow = !!end && now >= t(end);
  const over = !!end && now >= t(end) + 60;
  useEffect(() => { const next = settleArrival(trip, arrivedNow); if (next !== trip) setTrip(next); }, [arrivedNow]);
  useEffect(() => { if (over && trip.ret) setTrip(null); }, [over]);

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
      {!arrived && (trip.legs
        ? route.gone && <p className="banner">Diese Verbindung fährt nicht mehr ({trip.line} → {trip.direction}, {trip.plan}). Plane neu, wenn du sie nicht mehr erreichst.</p>
        : !route.matched && <p className="banner">{shortName(trip.dest.name)} erreichst du nicht mit der gewählten Fahrt ({trip.line} → {trip.direction}, {trip.plan}). Das ist die nächste passende Verbindung.</p>)}
      <Legs route={route} rides={rides} now={now} arrived={arrived} />
      <BackChoice trip={trip} setTrip={setTrip} rides={rides} arr={t(arrival)} arrived={arrived} now={now} open={backOpen} onClose={onCloseBack} />
    </>
  );
}

function BackChoice({ trip, setTrip, rides, arr, arrived, now, open, onClose }) {
  const [otherFrom, setOtherFrom] = useState(false);
  const b = trip.back;
  const pick = (leg, r) => {
    const { stopId, stopName, line, direction, platform, plan, ts } = tripFromLeg(leg, null);
    setTrip(pickReturn(trip, { stopId, stopName, line, direction, platform, plan, ts, legs: legsOfRoute(r) }, arrived));
    onClose();
  };
  return (
    <>
      {b && !trip.ret && (
        <>
          <h2 className="sec">Rückfahrt</h2>
          <div className="dest">
            <span className="bl"><span className="line sm">{b.line}</span><span>{b.direction} · ab {shortName(b.stopName)} <b>{hhmm(b.ts)}</b>{hhmm(b.ts) !== b.plan && <s> {b.plan}</s>}</span></span>
            <button type="button" className="x" onClick={() => setTrip({ ...trip, back: null })} aria-label="Rückfahrt zurücknehmen" title="Rückfahrt zurücknehmen"><Undo /></button>
          </div>
          <p className="hint">Wird nach der Ankunft automatisch dein neuer Sprung und endet, wenn du wieder in {shortName(trip.stopName)} bist.</p>
        </>
      )}
      {open && (
        <>
          <h2 className="sec">{shortName(trip.dest.name)} <Arrow width="14" height="14" /> {shortName(trip.stopName)}</h2>
          <p className="hint">{arrived ? 'Tippe die Bahn, mit der du zurückfährst – sie wird dein neuer Sprung.' : 'Tippe die Bahn zurück – sie wird nach der Ankunft dein neuer Sprung.'}</p>
          {rides.slice().reverse().map((l, i) => <ReturnList key={i} from={l.stops.at(-1)} title={i > 0} home={trip.stopId} now={now} arr={i === 0 ? arr : t(l.stops.at(-1))} onPick={pick} />)}
          {arrived && (otherFrom
            ? (
              <>
                <h2 className="sec">Von anderer Haltestelle zurück</h2>
                <div className="box backpick">
                  <Planner back fixedDest={{ id: trip.stopId, name: trip.stopName }} invite={trip.invite || []} setTrip={setTrip} onCancel={() => setOtherFrom(false)} />
                </div>
              </>
            )
            : <button type="button" className="ghost" onClick={() => setOtherFrom(true)}>Von anderer Haltestelle zurück</button>)}
          <button type="button" className="ghost" onClick={onClose}>Schließen</button>
        </>
      )}
    </>
  );
}

function Legs({ route, rides, now, arrived }) {
  if (arrived && rides.length > 1) {
    return (
      <div className="leg">
        <StopList stops={rides.flatMap((l) => l.stops)} now={now} arrived mark={(j, n) => (j === n - 1 ? 'Ausstieg' : null)} />
      </div>
    );
  }
  return route.legs.map((l, i) => l.type === 'walk'
    ? <p key={i} className="walk" aria-label="Fußweg"><Paws />{l.minutes ? ` ${l.minutes} min` : ''}</p>
    : (
      <div key={i} className="leg">
        <h2 className="sec"><span className="line sm">{l.line}</span> {l.direction}</h2>
        <StopList stops={l.stops} now={now} arrived={arrived}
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
  return <div className="ret">{title && <h3>ab {from.name}</h3>}<ReturnRows routes={routes} now={now} min={arr} onPick={onPick} /></div>;
}

function ReturnRows({ routes, now, min, onPick }) {
  if (!routes) return <p className="hint">Lade Rückfahrten …</p>;
  const list = routes.map((r) => ({ r, l: r.legs.find((x) => x.type === 'ride') })).filter(({ l }) => l && t(l.stops[0]) > Math.max(now, min) - 20).slice(0, 4);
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
