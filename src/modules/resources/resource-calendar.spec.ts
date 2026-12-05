import { blocksOverlappingFilter, dayCount, isYmd, osloDayRange, osloDaysTouched } from './resource-calendar';

describe('resource calendar helpers', () => {
  it('validates YYYY-MM-DD strings', () => {
    expect(isYmd('2026-12-24')).toBe(true);
    expect(isYmd('2026-02-30')).toBe(false);
    expect(isYmd('2026-1-01')).toBe(false);
    expect(isYmd(undefined)).toBe(false);
  });

  it('maps an interval to the Oslo days it touches', () => {
    // 15:00 on 10 Dec to 12:00 on 12 Dec, Oslo time (UTC+1 in winter)
    expect(osloDaysTouched(new Date('2026-12-10T14:00:00Z'), new Date('2026-12-12T11:00:00Z'))).toEqual({
      firstDay: '2026-12-10',
      lastDay: '2026-12-12',
    });
  });

  it('does not count the next day for a booking ending at Oslo midnight', () => {
    expect(osloDaysTouched(new Date('2026-12-10T17:00:00Z'), new Date('2026-12-10T23:00:00Z'))).toEqual({
      firstDay: '2026-12-10',
      lastDay: '2026-12-10',
    });
  });

  it('uses Oslo, not UTC, for the day boundary', () => {
    // 23:30 UTC on 10 Dec is 00:30 on 11 Dec in Oslo
    expect(osloDaysTouched(new Date('2026-12-10T23:30:00Z'), new Date('2026-12-11T01:00:00Z')).firstDay).toBe('2026-12-11');
  });

  it('builds an inclusive block overlap filter', () => {
    expect(blocksOverlappingFilter(new Date('2026-12-10T14:00:00Z'), new Date('2026-12-12T11:00:00Z'))).toEqual({
      startDay: { $lte: '2026-12-12' },
      endDay: { $gte: '2026-12-10' },
    });
  });

  it('turns a day range into instants, across a DST change', () => {
    const { start, end } = osloDayRange('2026-03-28', '2026-03-29');
    expect(start.toISOString()).toBe('2026-03-27T23:00:00.000Z');
    expect(end.toISOString()).toBe('2026-03-29T22:00:00.000Z');
  });

  it('counts days inclusively', () => {
    expect(dayCount('2026-12-01', '2026-12-01')).toBe(1);
    expect(dayCount('2026-03-28', '2026-03-30')).toBe(3);
  });
});
