import { hhmm, ridesOf, sightDeparture } from './connection.js';

const COUNTDOWN_FROM_MIN = 10;
const ALERT_AT_MIN = 5;
const DEPARTURE_MOVED = 120;
const NEXT_STOP_LEAD = 120;
const ARRIVAL_LATER = 300;
const APP_ARRIVES_EARLIER = 60;

export const short = (name = '') => name.replace(/,\s*Köln.*$/, '');

const minuteOfDay = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
export function planTs(trip) {
  let diff = minuteOfDay(hhmm(trip.ts)) - minuteOfDay(trip.plan);
  if (diff > 720) diff -= 1440;
  if (diff < -720) diff += 1440;
  return Math.floor(trip.ts / 60) * 60 - diff * 60;
}

const timeAt = (stop) => stop.rt ?? stop.plan;

const sameRide = (a, b) => a.stopId === b.stopId && a.line === b.line && a.plan === b.plan && a.selectedAt === b.selectedAt;

const minutesLeft = (dep, now) => Math.max(1, Math.round((dep - now) / 60));

export const pickedOnBoard = (trip) => trip.selectedAt >= trip.ts;

function changesAlreadyMade(trip, now) {
  const legs = trip.legs || [];
  const delay = Math.max(0, trip.ts - (legs[0]?.dep ?? trip.ts));
  return Object.fromEntries(legs.slice(0, -1).flatMap((leg, i) => (leg.arr + delay <= now ? [[`${leg.to.id}|${i}`, true]] : [])));
}

const stateAtPick = (trip, now) => {
  const seen = sightDeparture(undefined, trip, trip.ts, trip.selectedAt);
  return {
    ...(minutesLeft(trip.ts, now) <= ALERT_AT_MIN && { alerted: true, appleDep: trip.ts }),
    ...(pickedOnBoard(trip) && { transfers: changesAlreadyMade(trip, now) }),
    ...(seen && { seen }),
  };
};

const toldContacts = (trip, state) =>
  state.told ?? (state.toldDeparture ? Object.fromEntries(trip.invite.map((email) => [email, state.arrival ?? null])) : {});

export function previousTrip(stored, storedState, trip) {
  const { ended, ...state } = storedState ?? {};
  if (!stored || (ended && !sameRide(stored, trip))) return { old: null, oldState: null };
  return { old: stored, oldState: state };
}

export function stateAfterEdit(old, trip, state, now) {
  if (!old || !sameRide(old, trip)) return stateAtPick(trip, now);
  const told = toldContacts(old, state);
  if (old.dest?.id === trip.dest?.id) return { ...state, told };
  const toldWithoutArrival = Object.fromEntries(Object.keys(told).map((email) => [email, null]));
  return { ...state, told: toldWithoutArrival, arrival: null, transfers: {}, soon: false, arrived: false, done: false };
}

export const arrivalUntold = (old, trip, state, now) =>
  !!trip.ret && !!old?.dest && !old.ret && !!state.toldDeparture && !state.arrived && !!state.arrival && now >= state.arrival - APP_ARRIVES_EARLIER;

export function countdownStep(trip, state, dep, now) {
  const next = { ...state, dep };
  if (!trip.countdown) return { pushes: [], state: next };
  const min = minutesLeft(dep, now);
  const time = hhmm(dep);
  const alerted = state.alerted ?? !!state.apple?.includes(ALERT_AT_MIN);
  const alert = !alerted && min <= ALERT_AT_MIN;
  const running = min <= COUNTDOWN_FROM_MIN || !!state.lastMin;
  const changed = min !== state.lastMin || time !== state.lastDep;
  const moved = alerted && !!state.appleDep && Math.abs(dep - state.appleDep) >= DEPARTURE_MOVED;

  const delay = Math.round((Math.floor(dep / 60) * 60 - planTs(trip)) / 60);
  const late = delay > 0 ? ` · +${delay} min (Plan ${trip.plan})` : time !== trip.plan ? ` (Plan ${trip.plan})` : '';
  const msg = (silent) => ({ title: `${trip.line} → ${trip.direction} in ${min} min`, body: `ab ${short(trip.stopName)} um ${time}${late}`, tag: 'countdown', silent, badge: min, ttl: silent ? 60 : Math.max(60, dep - now) });

  const pushes = [];
  if (running && (changed || alert)) {
    pushes.push({ to: 'owner', only: 'other', msg: msg(!alert) });
    Object.assign(next, { lastMin: min, lastDep: time });
  }
  if (alert || moved) {
    pushes.push({ to: 'owner', only: 'apple', msg: msg(false) });
    next.appleDep = dep;
  }
  next.alerted = alerted || alert;
  return { pushes, state: next };
}

export function nextStopStep(state, route, now) {
  const rides = ridesOf(route);
  const isNext = ({ stops, stopsUnknown }) => {
    const before = stopsUnknown ? null : stops.at(-2);
    return now >= timeAt(stops[0]) && ((before && now >= timeAt(before)) || now >= timeAt(stops.at(-1)) - NEXT_STOP_LEAD);
  };
  const pushes = [];
  const transfers = { ...state.transfers };
  rides.slice(0, -1).forEach((ride, i) => {
    const at = ride.stops.at(-1), onward = rides[i + 1], from = onward.stops[0];
    const key = `${at.id}|${i}`;
    if (transfers[key] || !isNext(ride)) return;
    pushes.push({ to: 'owner', msg: {
      title: `Nächster Halt: ${at.name} – umsteigen`,
      body: `${onward.line} → ${onward.direction} um ${hhmm(timeAt(from))}${from.platform ? `, Gleis ${from.platform}` : ''}`,
      tag: 'transfer',
    } });
    transfers[key] = true;
  });
  const last = rides.at(-1), end = last.stops.at(-1), arr = timeAt(end);
  const getOff = !state.soon && isNext(last) && now < arr;
  if (getOff) pushes.push({ to: 'owner', msg: { title: `Nächster Halt: ${end.name} – aussteigen`, body: `Ankunft ${hhmm(arr)}`, tag: 'soon' } });
  return { pushes, state: { ...state, transfers, soon: !!state.soon || getOff } };
}

const setOffMessage = (trip, state, arr, who) => ({
  title: `${who} ist losgefahren`,
  body: arr ? `${trip.line} → ${trip.direction}, Ankunft ${short(trip.dest.name)} um ${hhmm(arr)}` : `${trip.line} → ${trip.direction} ab ${short(trip.stopName)} um ${hhmm(state.dep)}`,
});

const onTheWayMessage = (trip, state, arr, who) => {
  const dest = !trip.dest ? '' : arr ? `, Ankunft ${short(trip.dest.name)} um ${hhmm(arr)}` : `, nach ${short(trip.dest.name)}`;
  return { title: `${who} ist unterwegs`, body: `${trip.line} → ${trip.direction} ab ${short(trip.stopName)} um ${hhmm(state.dep || trip.ts)}${dest}` };
};

const laterMessage = (trip, arr, who) => ({ title: `${who}: neue Ankunftszeit`, body: `${short(trip.dest.name)} um ${hhmm(arr)} (später als gemeldet)` });

const withArrival = (told, emails, arr) => ({ ...told, ...Object.fromEntries(emails.map((email) => [email, arr])) });

function startStep(trip, state, arr, message, { who, tag, followUrl, contacts }) {
  const told = toldContacts(trip, state);
  const fresh = contacts.filter((email) => !(email in told));
  const pushes = fresh.length ? [{ to: fresh, msg: { ...message(trip, state, arr, who), tag, url: followUrl } }] : [];
  return { pushes, told: withArrival(told, fresh, arr) };
}

export function inviteStep(trip, state, ctx) {
  if (trip.ret || !state.toldDeparture || state.arrived) return { pushes: [], state };
  const { pushes, told } = startStep(trip, state, state.arrival ?? null, onTheWayMessage, ctx);
  return { pushes, state: { ...state, told } };
}

export function contactStep(trip, state, arr, now, ctx) {
  const next = { ...state, toldDeparture: true, arrival: arr };
  if (trip.ret) return { pushes: [], state: next };
  const start = startStep(trip, state, arr, state.toldDeparture || pickedOnBoard(trip) ? onTheWayMessage : setOffMessage, ctx);
  const awaitingArrival = Object.keys(start.told).filter((email) => start.told[email] === null);
  const told = withArrival(start.told, awaitingArrival, arr);
  const late = now < arr ? ctx.contacts.filter((email) => arr - told[email] >= ARRIVAL_LATER) : [];
  if (!late.length) return { pushes: start.pushes, state: { ...next, told } };
  const later = { to: late, msg: { ...laterMessage(trip, arr, ctx.who), tag: ctx.tag, url: ctx.followUrl } };
  return { pushes: [...start.pushes, later], state: { ...next, told: withArrival(told, late, arr) } };
}
