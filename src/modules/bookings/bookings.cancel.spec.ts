import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { BookingsService } from './bookings.service';
import { Booking, BookingStatus } from './schemas/booking.schema';
import { Resource } from '../resources/schemas/resource.schema';
import { ResourceBlock } from '../resources/schemas/resource-block.schema';
import { TenantProfile } from '../tenant-profiles/schemas/tenant-profile.schema';
import { User, UserRole } from '../users/schemas/user.schema';
import { NotificationService } from '../../shared/services/notification.service';
import { EmailService } from '../../shared/services/email.service';
import { ConceptsService } from '../concepts/concepts.service';

jest.mock('../../shared/services/s3.service', () => ({ S3Service: class S3Service {} }));

const orgId = new Types.ObjectId().toString();
const residentId = new Types.ObjectId().toString();
const hostId = new Types.ObjectId().toString();
const bookingId = new Types.ObjectId().toString();
const HOUR = 60 * 60 * 1000;

const query = (result: unknown) => {
  const q: any = {};
  for (const m of ['populate', 'select']) q[m] = jest.fn(() => q);
  q.exec = jest.fn().mockResolvedValue(result);
  q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return q;
};

describe('BookingsService.cancel and the cancellation deadline', () => {
  let service: BookingsService;
  let booking: any;
  let resource: any;

  const build = async () => {
    const users: Record<string, any> = {
      [residentId]: { _id: new Types.ObjectId(residentId), role: UserRole.RESIDENT, name: 'Kari Nordmann', email: 'kari@example.com' },
      [hostId]: { _id: new Types.ObjectId(hostId), role: UserRole.BOARD, name: 'Husvert', email: 'host@example.com' },
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        {
          provide: getModelToken(Booking.name),
          useValue: { findOne: jest.fn(() => query(booking)), findById: jest.fn(() => query(booking)) },
        },
        { provide: getModelToken(Resource.name), useValue: { findById: jest.fn().mockResolvedValue(resource) } },
        { provide: getModelToken(ResourceBlock.name), useValue: {} },
        { provide: getModelToken(TenantProfile.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: { findById: jest.fn(async (id) => users[String(id)] ?? users[residentId]) } },
        { provide: NotificationService, useValue: { createNotification: jest.fn().mockResolvedValue(null) } },
        { provide: EmailService, useValue: { sendBookingCancellation: jest.fn().mockResolvedValue(undefined) } },
        { provide: ConceptsService, useValue: {} },
      ],
    }).compile();
    service = module.get(BookingsService);
  };

  const bookingStartingIn = (hours: number, status = BookingStatus.CONFIRMED) => ({
    _id: new Types.ObjectId(bookingId),
    organizationId: new Types.ObjectId(orgId),
    userId: new Types.ObjectId(residentId),
    resourceId: new Types.ObjectId(),
    status,
    startDate: new Date(Date.now() + hours * HOUR),
    endDate: new Date(Date.now() + (hours + 5) * HOUR),
    save: jest.fn(),
  });

  beforeEach(() => {
    resource = { _id: new Types.ObjectId(), name: 'Selskapslokalet', cancellationDeadlineHours: 48 };
  });

  it('lets a resident cancel before the deadline', async () => {
    booking = bookingStartingIn(72);
    await build();
    await service.cancel(bookingId, residentId, orgId);
    expect(booking.status).toBe(BookingStatus.CANCELLED);
    expect(booking.save).toHaveBeenCalled();
  });

  it('stops a resident after the deadline, with a Norwegian message', async () => {
    booking = bookingStartingIn(24);
    await build();
    const error = await service.cancel(bookingId, residentId, orgId).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(
      'Fristen for avbestilling (48 timer før start) har gått ut. Kontakt husvert hvis du må avbestille.',
    );
    expect(booking.save).not.toHaveBeenCalled();
    expect(booking.status).toBe(BookingStatus.CONFIRMED);
  });

  it('lets the house host cancel after the deadline', async () => {
    booking = bookingStartingIn(24);
    await build();
    await service.cancel(bookingId, hostId, orgId);
    expect(booking.status).toBe(BookingStatus.CANCELLED);
  });

  it('lets a resident withdraw a pending request after the deadline', async () => {
    booking = bookingStartingIn(24, BookingStatus.PENDING);
    await build();
    await service.cancel(bookingId, residentId, orgId);
    expect(booking.status).toBe(BookingStatus.CANCELLED);
  });

  it.each([undefined, 0])('has no deadline when the room has none (%s)', async (hours) => {
    resource.cancellationDeadlineHours = hours;
    booking = bookingStartingIn(1);
    await build();
    await service.cancel(bookingId, residentId, orgId);
    expect(booking.status).toBe(BookingStatus.CANCELLED);
  });
});
