import { ridesOf } from './connection.js';

const WINDOW_MIN = 30;
const SEARCH_MIN_AGO = [WINDOW_MIN, 20, 10, 5];

const timeAt = (stop) => stop.rt ?? stop.plan;
const departure = (route) => timeAt(ridesOf(route)[0].stops[0]);
const arrival = (route) => timeAt(ridesOf(route).at(-1).stops.at(-1));

export const onBoardSearchTimes = (now) => SEARCH_MIN_AGO.map((min) => Math.floor(now) - min * 60);

export const isUnderWay = (route, now) => departure(route) <= now && departure(route) >= now - WINDOW_MIN * 60 - 60 && arrival(route) > now;

export const lastDepartedFirst = (a, b) => departure(b) - departure(a) || arrival(a) - arrival(b);

export function sinceDeparture(ts, now) {
  const min = Math.floor((now - ts) / 60);
  return min < 1 ? { text: 'gerade' } : { prefix: 'vor', text: String(min), unit: 'min' };
}
