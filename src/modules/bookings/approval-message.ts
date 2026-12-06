import { formatInTimeZone } from 'date-fns-tz';
import { nb } from 'date-fns/locale';
import { ResourceType } from '../resources/schemas/resource.schema';
import { osloDaysTouched } from '../resources/resource-calendar';

const OSLO_TZ = 'Europe/Oslo';

/** How Grunnsteinen names the room in its approval texts; null for rooms without a rental agreement. */
export function approvalRoomName(type: ResourceType | string | undefined): 'selskapsrommet' | 'gjesterommet' | null {
  switch (type) {
    case ResourceType.SELSKAPSLOKALE:
    case ResourceType.SAMLINGEN:
      return 'selskapsrommet';
    case ResourceType.GJESTEVAERELSER:
      return 'gjesterommet';
    default:
      return null;
  }
}

/**
 * The booked days in Oslo time, Norwegian: "12. desember 2026", "12.–14. desember 2026",
 * "28. november – 2. desember 2026", "30. desember 2026 – 2. januar 2027".
 */
export function formatBookingDates(start: Date, end: Date): string {
  const { firstDay, lastDay } = osloDaysTouched(new Date(start), new Date(end));
  const first = new Date(start);
  const last = new Date(Math.max(new Date(end).getTime() - 1, first.getTime()));
  const fmt = (d: Date, pattern: string) => formatInTimeZone(d, OSLO_TZ, pattern, { locale: nb });
  if (firstDay === lastDay) return fmt(first, 'd. MMMM yyyy');
  if (firstDay.slice(0, 7) === lastDay.slice(0, 7)) return `${fmt(first, 'd.')}–${fmt(last, 'd. MMMM yyyy')}`;
  if (firstDay.slice(0, 4) === lastDay.slice(0, 4)) return `${fmt(first, 'd. MMMM')} – ${fmt(last, 'd. MMMM yyyy')}`;
  return `${fmt(first, 'd. MMMM yyyy')} – ${fmt(last, 'd. MMMM yyyy')}`;
}

type MessageResource = {
  name: string;
  type?: ResourceType | string;
  cancellationDeadlineHours?: number | null;
};

/** "1 time", "48 timer". */
export function formatHours(hours: number): string {
  return hours === 1 ? '1 time' : `${hours} timer`;
}

/**
 * The last moment a resident may cancel a booking starting at `start`, or null when the
 * room has no deadline.
 */
export function cancellationDeadline(start: Date, hours: number | null | undefined): Date | null {
  if (!hours || hours <= 0) return null;
  return new Date(new Date(start).getTime() - hours * 60 * 60 * 1000);
}

function deadlineSentence(resource: MessageResource): string {
  const hours = resource.cancellationDeadlineHours;
  return hours && hours > 0 ? ` Frist for avbestilling er ${formatHours(hours)} før leieperioden starter.` : '';
}

/** Notification and email text for an approved booking request (wording from Grunnsteinen, 2026-12). */
export function approvalMessage(
  resource: MessageResource,
  start: Date,
  end: Date,
): { title: string; message: string } {
  const dates = formatBookingDates(start, end);
  const room = approvalRoomName(resource.type);
  if (!room) {
    return { title: 'Booking godkjent', message: `Bookingen din av «${resource.name}» (${dates}) er godkjent.` };
  }
  const place = room === 'selskapsrommet' ? 'lokalet' : 'gjesterommet';
  return {
    title: 'Booking godkjent',
    message:
      `Din forespørsel om booking av ${room} (${dates}) er godkjent. ` +
      `Før du får tilgang til ${place} skal det inngås en leieavtale sammen med husvert.` +
      deadlineSentence(resource),
  };
}

/** Text for a booking the house host made on a tenant's behalf. */
export function hostBookingMessage(
  resource: MessageResource,
  start: Date,
  end: Date,
): { title: string; message: string } {
  const dates = formatBookingDates(start, end);
  const room = approvalRoomName(resource.type);
  if (!room) {
    return { title: 'Booking bekreftet', message: `Husvert har booket «${resource.name}» for deg (${dates}).` };
  }
  const place = room === 'selskapsrommet' ? 'lokalet' : 'gjesterommet';
  return {
    title: 'Booking bekreftet',
    message:
      `Husvert har booket ${room} for deg (${dates}). ` +
      `Før du får tilgang til ${place} skal det inngås en leieavtale sammen med husvert.` +
      deadlineSentence(resource),
  };
}
