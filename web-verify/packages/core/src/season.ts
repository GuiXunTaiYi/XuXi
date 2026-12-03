import { parseLocalDate } from './localDate';
import { offsetMinutesAt } from './timezone';
import type { LocalDate } from './types';

/*
 * Season of a calendar date, for decoration only (the page-header art).
 * Boundaries follow the traditional Chinese solar terms, which match the app's
 * language: 立春 ~Feb 4, 立夏 ~May 5, 立秋 ~Aug 7, 立冬 ~Nov 7 (fixed
 * approximations; the real dates move by a day). Southern-hemisphere zones get
 * the opposite season.
 */

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export const SEASON_LABEL: Record<Season, string> = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };

/** [month, day] each season starts on, northern hemisphere. */
const STARTS: Array<[number, number, Season]> = [
  [2, 4, 'spring'],
  [5, 5, 'summer'],
  [8, 7, 'autumn'],
  [11, 7, 'winter'],
];

const OPPOSITE: Record<Season, Season> = { spring: 'autumn', summer: 'winter', autumn: 'spring', winter: 'summer' };

/** Southern zones without daylight saving (DST can't tell them apart); zones with DST are detected from their offsets. */
const SOUTHERN_NO_DST = new Set([
  'Africa/Johannesburg', 'Africa/Maputo', 'Africa/Harare', 'Africa/Lusaka', 'Africa/Windhoek', 'Africa/Gaborone', 'Africa/Maseru',
  'Africa/Mbabane', 'Africa/Blantyre', 'Africa/Luanda', 'Africa/Lubumbashi', 'Africa/Dar_es_Salaam', 'Africa/Kinshasa',
  'America/Sao_Paulo', 'America/Buenos_Aires', 'America/Montevideo', 'America/Lima', 'America/La_Paz',
  'America/Bahia', 'America/Recife', 'America/Fortaleza', 'America/Belem', 'America/Cuiaba', 'America/Campo_Grande', 'America/Maceio',
  'Indian/Mauritius', 'Indian/Reunion', 'Indian/Antananarivo', 'Indian/Mayotte', 'Indian/Cocos', 'Indian/Christmas',
  'Pacific/Fiji', 'Pacific/Tongatapu', 'Pacific/Apia', 'Pacific/Noumea', 'Pacific/Port_Moresby', 'Pacific/Efate', 'Pacific/Guadalcanal',
  'Pacific/Rarotonga', 'Pacific/Tahiti', 'Pacific/Marquesas', 'Pacific/Gambier', 'Pacific/Pitcairn', 'Pacific/Norfolk', 'Pacific/Nauru',
  'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Dili',
]);

export function isSouthernHemisphereZone(zone: string, year = 2026): boolean {
  if (zone.startsWith('Australia/') || zone.startsWith('Antarctica/') || zone.startsWith('America/Argentina/') || SOUTHERN_NO_DST.has(zone)) return true;
  try {
    // Daylight saving in January (offset above July's) means a southern summer.
    return offsetMinutesAt(Date.UTC(year, 0, 15, 12), zone) > offsetMinutesAt(Date.UTC(year, 6, 15, 12), zone);
  } catch {
    return false;
  }
}

export function seasonOf(date: LocalDate, zone: string): Season {
  const { year, month, day } = parseLocalDate(date);
  let season: Season = 'winter';
  for (const [m, d, s] of STARTS) if (month > m || (month === m && day >= d)) season = s;
  return isSouthernHemisphereZone(zone, year) ? OPPOSITE[season] : season;
}
