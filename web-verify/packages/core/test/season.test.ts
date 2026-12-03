import { describe, expect, it } from 'vitest';
import { isSouthernHemisphereZone, seasonOf } from '../src';

describe('seasons (decoration only)', () => {
  it('follows the solar-term boundaries in the north', () => {
    const z = 'Asia/Shanghai';
    expect(['2026-02-03', '2026-02-04', '2026-05-04', '2026-05-05', '2026-08-07', '2026-11-06', '2026-11-07', '2026-12-31', '2027-01-01'].map((d) => seasonOf(d, z))).toEqual([
      'winter', 'spring', 'spring', 'summer', 'autumn', 'autumn', 'winter', 'winter', 'winter',
    ]);
  });

  it('flips for southern-hemisphere zones, with or without daylight saving', () => {
    expect(seasonOf('2026-11-26', 'Australia/Sydney')).toBe('summer');
    expect(seasonOf('2026-01-15', 'Pacific/Auckland')).toBe('summer');
    expect(seasonOf('2026-07-15', 'America/Santiago')).toBe('winter');
    expect(seasonOf('2026-07-15', 'Africa/Johannesburg')).toBe('winter');
    expect(seasonOf('2026-07-15', 'America/Sao_Paulo')).toBe('winter');
    expect(seasonOf('2026-07-15', 'Australia/Brisbane')).toBe('winter');
  });

  it('keeps northern and equatorial-north zones as they are', () => {
    for (const z of ['America/New_York', 'Europe/London', 'Asia/Kolkata', 'Pacific/Kiritimati', 'UTC', 'Asia/Singapore']) expect(isSouthernHemisphereZone(z), z).toBe(false);
    expect(seasonOf('2026-07-15', 'America/New_York')).toBe('summer');
    expect(isSouthernHemisphereZone('Not/AZone')).toBe(false);
  });
});
