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

async function findLegs(fetchRoutes, legs) {
  const answers = await Promise.allSettled(legs.map(async (leg) => {
    const routes = await fetchRoutes({ from: leg.from.id, to: leg.to.id, t: searchBefore(leg.dep) });
    return routes.find((r) => sameLegs(r, [leg])) || null;
  }));
  const answered = answers.filter((a) => a.status === 'fulfilled').map((a) => a.value);
  return {
    rides: answered.filter(Boolean).flatMap(ridesOf),
    gone: answered.includes(null),
  };
}

export async function findConnection(fetchRoutes, trip, startTs) {
  const stored = cleanLegs(trip.legs);
  if (!stored) return { ...followConnection(await fetchRoutes({ t: startTs }), trip), gone: false };
  const routes = await fetchRoutes({ t: searchBefore(stored[0].dep) }).catch(() => []);
  const whole = followConnection(routes, trip);
  if (whole.running) return { ...whole, gone: false };
  const { rides, gone } = await findLegs(fetchRoutes, stored);
  if (rides.length === stored.length) return { route: { legs: rides }, running: true, live: true, gone: false };
  return { ...whole, gone };
}
