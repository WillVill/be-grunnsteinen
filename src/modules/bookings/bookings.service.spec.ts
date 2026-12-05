import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { BookingsService } from './bookings.service';
import { Booking, BookingStatus } from './schemas/booking.schema';
import { Resource } from '../resources/schemas/resource.schema';
import { ResourceBlock } from '../resources/schemas/resource-block.schema';
import { User, UserRole } from '../users/schemas/user.schema';
import { NotificationService } from '../../shared/services/notification.service';
import { EmailService } from '../../shared/services/email.service';
import { ConceptsService } from '../concepts/concepts.service';

// S3Service (reached through the notification imports) pulls in ESM-only uuid, which Jest can't parse.
jest.mock('../../shared/services/s3.service', () => ({ S3Service: class S3Service {} }));

const orgId = new Types.ObjectId().toString();
const otherOrgId = new Types.ObjectId().toString();
const adminId = new Types.ObjectId().toString();
const bookingId = new Types.ObjectId().toString();
const resourceId = new Types.ObjectId().toString();

/** A Mongoose query stand-in: chainable, resolved by exec() or by awaiting it. */
const query = (result: unknown) => {
  const q: any = {};
  for (const m of ['populate', 'select', 'sort', 'skip', 'limit', 'lean']) q[m] = jest.fn(() => q);
  q.exec = jest.fn().mockResolvedValue(result);
  q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
  return q;
};

describe('BookingsService organisation scoping', () => {
  let service: BookingsService;
  let bookingFindOne: jest.Mock;
  let bookingFindOneAndUpdate: jest.Mock;
  let bookingCreate: jest.Mock;
  let resourceFindOne: jest.Mock;
  let blockFindOne: jest.Mock;
  let resourceFindById: jest.Mock;
  let createNotification: jest.Mock;
  let sendBookingConfirmation: jest.Mock;
  let booking: any;

  /** Records only exist in `orgId`: findOne honours the organisation like Mongo would. */
  const inOrg = (result: () => unknown) => (filter: { organizationId?: Types.ObjectId }) =>
    query(filter.organizationId?.equals(orgId) ? result() : null);

  beforeEach(async () => {
    booking = {
      _id: new Types.ObjectId(bookingId),
      organizationId: new Types.ObjectId(orgId),
      userId: new Types.ObjectId(),
      resourceId: new Types.ObjectId(resourceId),
      status: BookingStatus.PENDING,
      startDate: new Date('2026-12-10T14:00:00Z'),
      endDate: new Date('2026-12-12T11:00:00Z'),
      save: jest.fn(),
    };
    blockFindOne = jest.fn().mockResolvedValue(null);
    resourceFindById = jest.fn().mockResolvedValue(null);
    createNotification = jest.fn().mockResolvedValue(null);
    sendBookingConfirmation = jest.fn().mockResolvedValue(undefined);
    bookingFindOne = jest.fn(inOrg(() => booking));
    bookingFindOneAndUpdate = jest.fn(() => query(booking));
    bookingCreate = jest.fn();
    resourceFindOne = jest.fn(inOrg(() => ({ _id: new Types.ObjectId(resourceId), isActive: true })));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        {
          provide: getModelToken(Booking.name),
          useValue: {
            findOne: bookingFindOne,
            findOneAndUpdate: bookingFindOneAndUpdate,
            findById: jest.fn(() => query(booking)),
            create: bookingCreate,
          },
        },
        { provide: getModelToken(Resource.name), useValue: { findOne: resourceFindOne, findById: resourceFindById } },
        { provide: getModelToken(ResourceBlock.name), useValue: { findOne: blockFindOne } },
        { provide: getModelToken(User.name), useValue: { findById: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), role: UserRole.ADMIN, name: 'Kari Nordmann', email: 'kari@example.com' }) } },
        { provide: NotificationService, useValue: { createNotification } },
        { provide: EmailService, useValue: { sendBookingConfirmation } },
        { provide: ConceptsService, useValue: {} },
      ],
    }).compile();

    service = module.get(BookingsService);
  });

  describe('foreign-org bookings read as not found', () => {
    it('approve', async () => {
      await expect(service.approve(bookingId, adminId, otherOrgId)).rejects.toBeInstanceOf(NotFoundException);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('reject', async () => {
      await expect(service.reject(bookingId, adminId, otherOrgId, 'nei')).rejects.toBeInstanceOf(NotFoundException);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('cancel', async () => {
      booking.status = BookingStatus.CONFIRMED;
      await expect(service.cancel(bookingId, adminId, otherOrgId)).rejects.toBeInstanceOf(NotFoundException);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('update', async () => {
      await expect(service.update(bookingId, adminId, true, otherOrgId, { adminNotes: 'x' } as any)).rejects.toBeInstanceOf(NotFoundException);
      expect(bookingFindOneAndUpdate).not.toHaveBeenCalled();
    });

    it('GET by id', async () => {
      await expect(service.findById(bookingId, adminId, true, otherOrgId)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('approves a booking in the own organisation', async () => {
    await service.approve(bookingId, adminId, orgId);
    expect(bookingFindOne.mock.calls[0][0]).toEqual({ _id: bookingId, organizationId: new Types.ObjectId(orgId) });
    expect(booking.status).toBe(BookingStatus.CONFIRMED);
    expect(booking.save).toHaveBeenCalled();
  });

  it('update keeps the organisation in the write filter', async () => {
    await service.update(bookingId, adminId, true, orgId, { adminNotes: 'x' } as any);
    expect(bookingFindOneAndUpdate.mock.calls[0][0]).toEqual({ _id: bookingId, organizationId: new Types.ObjectId(orgId) });
  });

  it('create rejects a resource from another organisation', async () => {
    const dto = { resourceId, startDate: new Date(), endDate: new Date() } as any;
    await expect(service.create(adminId, otherOrgId, dto)).rejects.toBeInstanceOf(NotFoundException);
    expect(resourceFindOne.mock.calls[0][0]).toEqual({ _id: resourceId, organizationId: new Types.ObjectId(otherOrgId) });
    expect(bookingCreate).not.toHaveBeenCalled();
  });

  describe('dates held by bookings and blocks', () => {
    it('approve is refused when the dates were blocked after the request', async () => {
      blockFindOne.mockResolvedValue({ startDay: '2026-12-11', endDay: '2026-12-11' });
      await expect(service.approve(bookingId, adminId, orgId)).rejects.toBeInstanceOf(BadRequestException);
      expect(booking.save).not.toHaveBeenCalled();
      expect(blockFindOne.mock.calls[0][0]).toEqual({
        resourceId: new Types.ObjectId(resourceId),
        startDay: { $lte: '2026-12-12' },
        endDay: { $gte: '2026-12-10' },
      });
    });

    it('approve checks only confirmed bookings, excluding the request itself', async () => {
      await service.approve(bookingId, adminId, orgId);
      const overlap = bookingFindOne.mock.calls.map((c) => c[0]).find((f) => f.status);
      expect(overlap.status).toEqual({ $in: [BookingStatus.CONFIRMED] });
      expect(overlap._id).toEqual({ $ne: new Types.ObjectId(bookingId) });
    });

    it('a new request is checked against pending and confirmed bookings', async () => {
      await service.checkAvailability(resourceId, booking.startDate, booking.endDate);
      const overlap = bookingFindOne.mock.calls[0][0];
      expect(overlap.status).toEqual({ $in: [BookingStatus.CONFIRMED, BookingStatus.PENDING] });
      expect(overlap.startDate).toEqual({ $lt: booking.endDate });
      expect(overlap.endDate).toEqual({ $gt: booking.startDate });
    });

    it('a blocked day makes the dates unavailable', async () => {
      blockFindOne.mockResolvedValue({ startDay: '2026-12-12', endDay: '2026-12-20' });
      await expect(service.checkAvailability(resourceId, booking.startDate, booking.endDate)).resolves.toBe(false);
    });
  });

  it('approval sends the guest room text in-app, by push and by email (once)', async () => {
    resourceFindById.mockResolvedValue({ name: 'Gjesterom 1', type: 'gjestevaerelser' });
    await service.approve(bookingId, adminId, orgId);

    const expected = expect.stringContaining('Din forespørsel om booking av gjesterommet (10.–12. desember 2026) er godkjent.');
    expect(createNotification).toHaveBeenCalledWith(
      booking.userId.toString(),
      expect.anything(),
      'Booking godkjent',
      expected,
      `/bookings/${bookingId}`,
      false,
      expect.anything(),
    );
    expect(sendBookingConfirmation).toHaveBeenCalledWith(expect.anything(), expect.anything(), expected);
  });
});
