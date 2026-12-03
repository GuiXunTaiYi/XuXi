import { parseLocalDate } from './localDate';
import { offsetMinutesAt } from './timezone';
import { LocalDate } from './types';

/*
 * Season of a calendar date, for decoration only (the page-header art).
 * Boundaries follow the traditional Chinese solar terms:
 * 立春 ~Feb 4, 立夏 ~May 5, 立秋 ~Aug 7, 立冬 ~Nov 7.
 * Southern-hemisphere zones get the opposite season.
 */

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export const SEASONS: Season[] = ['spring', 'summer', 'autumn', 'winter'];

export function seasonLabel(season: Season): string {
  switch (season) {
    case 'spring': return '春';
    case 'summer': return '夏';
    case 'autumn': return '秋';
    case 'winter': return '冬';
  }
}

interface SeasonStart {
  month: number;
  day: number;
  season: Season;
}

const STARTS: SeasonStart[] = [
  { month: 2, day: 4, season: 'spring' },
  { month: 5, day: 5, season: 'summer' },
  { month: 8, day: 7, season: 'autumn' },
  { month: 11, day: 7, season: 'winter' }
];

function oppositeSeason(season: Season): Season {
  switch (season) {
    case 'spring': return 'autumn';
    case 'summer': return 'winter';
    case 'autumn': return 'spring';
    case 'winter': return 'summer';
  }
}

const SOUTHERN_NO_DST: Set<string> = new Set([
  'Africa/Johannesburg', 'Africa/Maputo', 'Africa/Harare', 'Africa/Lusaka', 'Africa/Windhoek', 'Africa/Gaborone', 'Africa/Maseru',
  'Africa/Mbabane', 'Africa/Blantyre', 'Africa/Luanda', 'Africa/Lubumbashi', 'Africa/Dar_es_Salaam', 'Africa/Kinshasa',
  'America/Sao_Paulo', 'America/Buenos_Aires', 'America/Montevideo', 'America/Lima', 'America/La_Paz',
  'America/Bahia', 'America/Recife', 'America/Fortaleza', 'America/Belem', 'America/Cuiaba', 'America/Campo_Grande', 'America/Maceio',
  'Indian/Mauritius', 'Indian/Reunion', 'Indian/Antananarivo', 'Indian/Mayotte', 'Indian/Cocos', 'Indian/Christmas',
  'Pacific/Fiji', 'Pacific/Tongatapu', 'Pacific/Apia', 'Pacific/Noumea', 'Pacific/Port_Moresby', 'Pacific/Efate', 'Pacific/Guadalcanal',
  'Pacific/Rarotonga', 'Pacific/Tahiti', 'Pacific/Marquesas', 'Pacific/Gambier', 'Pacific/Pitcairn', 'Pacific/Norfolk', 'Pacific/Nauru',
  'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Dili'
]);

export function isSouthernHemisphereZone(zone: string, year: number = 2026): boolean {
  if (zone.startsWith('Australia/') || zone.startsWith('Antarctica/') ||
    zone.startsWith('America/Argentina/') || SOUTHERN_NO_DST.has(zone)) {
    return true;
  }
  try {
    return offsetMinutesAt(Date.UTC(year, 0, 15, 12), zone) > offsetMinutesAt(Date.UTC(year, 6, 15, 12), zone);
  } catch (_) {
    return false;
  }
}

export function seasonOf(date: LocalDate, zone: string): Season {
  const parts = parseLocalDate(date);
  let season: Season = 'winter';
  for (const s of STARTS) {
    if (parts.month > s.month || (parts.month === s.month && parts.day >= s.day)) {
      season = s.season;
    }
  }
  return isSouthernHemisphereZone(zone, parts.year) ? oppositeSeason(season) : season;
}
