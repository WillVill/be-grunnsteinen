import { approvalMessage, approvalRoomName, formatBookingDates } from './approval-message';
import { ResourceType } from '../resources/schemas/resource.schema';

describe('approval messages', () => {
  it('maps room types to the two texts', () => {
    expect(approvalRoomName(ResourceType.SELSKAPSLOKALE)).toBe('selskapsrommet');
    expect(approvalRoomName(ResourceType.SAMLINGEN)).toBe('selskapsrommet');
    expect(approvalRoomName(ResourceType.GJESTEVAERELSER)).toBe('gjesterommet');
    expect(approvalRoomName(ResourceType.UTSTYR)).toBeNull();
  });

  it('formats booked days in Oslo time', () => {
    // 18:00–23:00 Oslo on 12 Dec
    expect(formatBookingDates(new Date('2026-12-12T17:00:00Z'), new Date('2026-12-12T22:00:00Z'))).toBe('12. desember 2026');
    // ends at Oslo midnight: still one day
    expect(formatBookingDates(new Date('2026-12-12T17:00:00Z'), new Date('2026-12-12T23:00:00Z'))).toBe('12. desember 2026');
    expect(formatBookingDates(new Date('2026-12-12T14:00:00Z'), new Date('2026-12-14T11:00:00Z'))).toBe('12.–14. desember 2026');
    expect(formatBookingDates(new Date('2026-11-28T14:00:00Z'), new Date('2026-12-02T11:00:00Z'))).toBe('28. november – 2. desember 2026');
    expect(formatBookingDates(new Date('2026-12-30T14:00:00Z'), new Date('2027-01-02T11:00:00Z'))).toBe('30. desember 2026 – 2. januar 2027');
    // 23:30 UTC is already the next day in Oslo
    expect(formatBookingDates(new Date('2026-12-12T23:30:00Z'), new Date('2026-12-13T02:00:00Z'))).toBe('13. desember 2026');
  });

  it('uses the party room text', () => {
    const { title, message } = approvalMessage(
      { name: 'Selskapslokalet', type: ResourceType.SELSKAPSLOKALE },
      new Date('2026-12-12T17:00:00Z'),
      new Date('2026-12-12T22:00:00Z'),
    );
    expect(title).toBe('Booking godkjent');
    expect(message).toBe(
      'Din forespørsel om booking av selskapsrommet (12. desember 2026) er godkjent. Før du får tilgang til lokalet skal det inngås en leieavtale sammen med husvert. Frist for avbestilling er 48 timer før leieperioden starter.',
    );
  });

  it('uses the guest room text', () => {
    const { message } = approvalMessage(
      { name: 'Gjesterom 1', type: ResourceType.GJESTEVAERELSER },
      new Date('2026-12-12T14:00:00Z'),
      new Date('2026-12-14T11:00:00Z'),
    );
    expect(message).toBe(
      'Din forespørsel om booking av gjesterommet (12.–14. desember 2026) er godkjent. Før du får tilgang til gjesterommet skal det inngås en leieavtale sammen med husvert. Frist for avbestilling er 48 timer før leieperioden starter.',
    );
  });

  it('keeps a short text for equipment', () => {
    const { message } = approvalMessage(
      { name: 'Tilhenger', type: ResourceType.UTSTYR },
      new Date('2026-12-12T08:00:00Z'),
      new Date('2026-12-12T16:00:00Z'),
    );
    expect(message).toBe('Bookingen din av «Tilhenger» (12. desember 2026) er godkjent.');
  });
});
