const hm = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
export const hhmm = (ts) => (ts ? hm.format(new Date(Math.floor(ts / 60) * 60000)) : '–');
const minute = (ts) => Math.floor(ts / 60);

export const ridesOf = (route) => route.legs.filter((l) => l.type === 'ride');

export const legsOfRoute = (route) => ridesOf(route).map((l) => {
  const from = l.stops[0], to = l.stops.at(-1);
  return { line: l.line, direction: l.direction, from: { id: from.id, name: from.name }, to: { id: to.id, name: to.name }, dep: from.plan, arr: to.plan };
});

export function cleanLegs(legs) {
  if (!Array.isArray(legs) || !legs.length || legs.length > 8) return null;
  const out = [];
  for (const l of legs) {
    if (!l || !l.line || !l.from?.id || !l.to?.id || !Number(l.dep) || !Number(l.arr)) return null;
    out.push({
      line: String(l.line).slice(0, 10), direction: String(l.direction || '').slice(0, 120),
      from: { id: String(l.from.id), name: String(l.from.name || '').slice(0, 120) },
      to: { id: String(l.to.id), name: String(l.to.name || '').slice(0, 120) },
      dep: Number(l.dep), arr: Number(l.arr),
    });
  }
  return out;
}

export function routeFromLegs(legs) {
  const stop = (s, plan) => ({ id: s.id, name: s.name, place: '', platform: null, plan, rt: null });
  return { legs: legs.map((l) => ({ type: 'ride', line: l.line, direction: l.direction, product: '', stops: [stop(l.from, l.dep), stop(l.to, l.arr)] })) };
}

const sameLegs = (route, legs) => {
  const rides = ridesOf(route);
  return rides.length === legs.length && rides.every((r, i) => {
    const l = legs[i], from = r.stops[0], to = r.stops.at(-1);
    return r.line === l.line && from.id === l.from.id && to.id === l.to.id && minute(from.plan) === minute(l.dep);
  });
};

const sameFirstRide = (route, trip) => {
  const r = ridesOf(route)[0];
  return !!r && r.line === trip.line && r.stops[0].id === trip.stopId && hhmm(r.stops[0].plan) === trip.plan;
};

const nextRide = (routes, trip) => routes.find((r) => { const f = ridesOf(r)[0]; return f && (f.stops[0].rt ?? f.stops[0].plan) >= trip.ts - 60; }) || routes[0] || null;

export function followConnection(routes, trip) {
  const stored = cleanLegs(trip.legs);
  if (stored) {
    const route = routes.find((r) => sameLegs(r, stored));
    return route ? { route, running: true, live: true } : { route: routeFromLegs(stored), running: false, live: false };
  }
  const exact = routes.find((r) => sameFirstRide(r, trip));
  if (exact) return { route: exact, running: true, live: true };
  const route = nextRide(routes, trip);
  return { route, running: false, live: !!route };
}

export const isUnknown = ({ live, gone }) => !live && !gone;

const searchBefore = (dep) => dep - 60;

const VERY_LATE = 600;
const KEPT_UNSEEN = 3600;

const delayOf = (ride) => {
  const s = ride.stops.find((x) => x.rt != null);
  return s ? s.rt - s.plan : null;
};

const recordFor = (seen, i, leg) => (seen?.[i] && sameLegs({ legs: [seen[i].ride] }, [leg]) ? seen[i] : null);

const sighting = (ride, now) => (delayOf(ride) >= VERY_LATE ? { at: now, ride } : null);

const orNothing = (seen) => (Object.keys(seen).length ? seen : undefined);
const byLeg = (records) => orNothing(Object.fromEntries(records.flatMap((r, i) => (r ? [[i, r]] : []))));

const delayed = (ride, delay) => ({ ...ride, stops: ride.stops.map((s) => ({ ...s, rt: s.rt ?? s.plan + delay })) });
const withKnownDelay = (ride, record) => (record ? delayed(ride, delayOf(ride) ?? delayOf(record.ride)) : ride);

function withKnownDelays(route, records) {
  const rides = ridesOf(route);
  return { ...route, legs: route.legs.map((l) => (l.type === 'ride' ? withKnownDelay(l, records[rides.indexOf(l)]) : l)) };
}

export function sightDeparture(seen, trip, dep, at) {
  const [leg] = cleanLegs(trip.legs) || [];
  if (!leg) return seen;
  const next = { ...seen };
  const delay = dep - leg.dep;
  if (delay >= VERY_LATE) next[0] = { at, ride: { ...delayed(routeFromLegs([leg]).legs[0], delay), stopsUnknown: true } };
  else delete next[0];
  return orNothing(next);
}

export const sightAtPick = (trip) => sightDeparture(undefined, trip, trip.ts, trip.selectedAt);

export function mergeSeen(own, trip, answer) {
  const other = answer?.trip;
  if (!other || other.selectedAt !== trip.selectedAt || other.dest?.id !== trip.dest?.id) return own;
  const merged = { ...own };
  for (const [i, record] of Object.entries(answer.state?.seen || {})) if (!(merged[i]?.at >= record.at)) merged[i] = record;
  return orNothing(merged);
}

export function inTurn() {
  let running = false, waiting = null;
  return async function run(check) {
    if (running) { waiting = check; return; }
    running = true;
    try { await check(); } finally {
      running = false;
      const next = waiting;
      waiting = null;
      if (next) run(next);
    }
  };
}

async function searchLeg(fetchRoutes, leg, dep) {
  const routes = await fetchRoutes({ from: leg.from.id, to: leg.to.id, t: searchBefore(dep) });
  const route = routes.find((r) => sameLegs(r, [leg]));
  return route ? ridesOf(route)[0] : null;
}

async function findLeg(fetchRoutes, leg, record, now, isLast) {
  let ride = await searchLeg(fetchRoutes, leg, leg.dep);
  if (!ride && record) {
    const delay = delayOf(record.ride);
    ride = await searchLeg(fetchRoutes, leg, leg.dep + delay).catch(() => null);
    const kept = delayed(record.ride, delay);
    const finished = !isLast && now >= kept.stops.at(-1).rt;
    if (!ride && (finished || now - record.at < KEPT_UNSEEN)) return { ride: kept, record };
  }
  if (!ride) return { ride: null, record };
  const found = withKnownDelay(ride, record);
  return { ride: found, record: sighting(found, now) };
}

async function findLegs(fetchRoutes, legs, records, now) {
  const answers = await Promise.allSettled(legs.map((leg, i) => findLeg(fetchRoutes, leg, records[i], now, i === legs.length - 1)));
  const answered = answers.filter((a) => a.status === 'fulfilled').map((a) => a.value);
  return {
    rides: answered.map((a) => a.ride).filter(Boolean),
    gone: answered.some((a) => !a.ride),
    seen: byLeg(answers.map((a, i) => (a.status === 'fulfilled' ? a.value.record : records[i]))),
  };
}

export async function findConnection(fetchRoutes, trip, startTs, { seen, now = Math.floor(Date.now() / 1000) } = {}) {
  const stored = cleanLegs(trip.legs);
  if (!stored) return { ...followConnection(await fetchRoutes({ t: startTs }), trip), gone: false, seen };
  const records = stored.map((leg, i) => recordFor(seen, i, leg));
  const routes = await fetchRoutes({ t: searchBefore(stored[0].dep) }).catch(() => []);
  const whole = followConnection(routes, trip);
  if (whole.running) {
    const route = withKnownDelays(whole.route, records);
    return { ...whole, route, gone: false, seen: byLeg(ridesOf(route).map((ride) => sighting(ride, now))) };
  }
  const found = await findLegs(fetchRoutes, stored, records, now);
  if (found.rides.length === stored.length) return { route: { legs: found.rides }, running: true, live: true, gone: false, seen: found.seen };
  return { ...whole, gone: found.gone, seen: found.seen };
}
