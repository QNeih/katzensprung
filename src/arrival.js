export const returnTrip = (trip) => ({
  ...trip.back, selectedAt: trip.selectedAt, dest: { id: trip.stopId, name: trip.stopName },
  invite: trip.invite || [], countdown: true, ret: true,
});

export const settleArrival = (trip, arrived) => (arrived && trip.back && !trip.ret ? returnTrip(trip) : trip);

export const pickReturn = (trip, back, arrived) => settleArrival({ ...trip, back }, arrived);

export function arrivalStep(trip, { who, dest, arrTime, tag, followUrl, hasInvited }) {
  const tell = (title) => (hasInvited ? [{ to: 'invited', msg: { title, body: `${dest} um ${arrTime}`, tag, url: followUrl } }] : []);
  if (trip.ret) return { pushes: tell(`${who} ist zurück`), next: null, end: true };
  return { pushes: tell(`${who} ist angekommen`), next: trip.back ? returnTrip(trip) : null, end: false };
}

export const withDestination = (trip, dest) => ({ ...trip, dest, legs: null, back: null });
