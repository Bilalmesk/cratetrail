// Shared catalog lookup, never authorization: the Worker decides which UTC day is open.
// This edition starts after the already-published 29 December challenge.
import {levels} from './levels.js';

const DAY = 86_400_000;
export const EXPERT_START = '2026-12-30';
const startDay = Date.parse(EXPERT_START+'T00:00:00Z') / DAY;
const classicSize = 1000; // Appending levels must not remap imported classic saves.
const byId = new Map(levels.map(l => [l.id,l]));
// Frozen publication order. Six crates, 40+ proven pushes; the verified route
// changes the crate being pushed ten or more times. No solver runs at page load.
const expert = [162,138,133,148,156,140,154,128,135,127,130,
                143,155,129,153,125,150,145,142,157,166,139]
  .map(number => byId.get('master-'+number));

export function utcDate(ms=Date.now()) {
  return new Date(ms).toISOString().slice(0,10);
}
function dayNumber(date) {
  if (typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const ms=Date.parse(date+'T00:00:00Z');
  return Number.isFinite(ms)&&utcDate(ms)===date ? ms/DAY : null;
}
export function legacyDailyLevel(date) {
  const day=dayNumber(date);
  return day===null?null:levels[((day%classicSize)+classicSize)%classicSize];
}
export function dailyLevel(date) {
  const day=dayNumber(date);
  if (day===null) return null;
  return day<startDay ? legacyDailyLevel(date) : expert[(day-startDay)%expert.length];
}
export function dailyInfo(ms=Date.now()) {
  const date=utcDate(ms),level=dailyLevel(date),opensAt=Math.floor(ms/DAY)*DAY;
  return {date,levelId:level.id,revision:level.revision,opensAt,endsAt:opensAt+DAY,
    serverNow:ms,mode:date<EXPERT_START?'classic':'expert'};
}
