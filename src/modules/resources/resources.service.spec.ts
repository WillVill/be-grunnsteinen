import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ResourcesService } from './resources.service';
import { Resource } from './schemas/resource.schema';
import { ResourceBlock } from './schemas/resource-block.schema';
import { Booking, BookingStatus } from '../bookings/schemas/booking.schema';
import { S3Service } from '../../shared/services/s3.service';
import { ConceptsService } from '../concepts/concepts.service';

// S3Service pulls in ESM-only uuid, which Jest can't parse.
jest.mock('../../shared/services/s3.service', () => ({ S3Service: class S3Service {} }));

const orgId = new Types.ObjectId().toString();
const otherOrgId = new Types.ObjectId().toString();
const resourceId = new Types.ObjectId().toString();

describe('ResourcesService organisation scoping', () => {
  let service: ResourcesService;
  let resourceFindOne: jest.Mock;
  let resourceFindOneAndUpdate: jest.Mock;
  let s3: { uploadFile: jest.Mock };
  let resource: any;
  let resourceCreate: jest.Mock;
  let assertBuildingInConcept: jest.Mock;
  let bookingFind: jest.Mock;
  let bookingFindOne: jest.Mock;
  let blockFind: jest.Mock;
  let blockCreate: jest.Mock;
  let blockDeleteOne: jest.Mock;
  let blockDeleteMany: jest.Mock;
  let resourceDeleteOne: jest.Mock;
  let bookingExists: jest.Mock;
  let bookings: any[];
  let blocks: any[];

  const ownFilter = { _id: resourceId, organizationId: new Types.ObjectId(orgId) };
  /** The resource only exists in `orgId`: lookups honour the organisation like Mongo would. */
  const inOrg = (result: () => unknown) => (filter: { organizationId?: Types.ObjectId }) =>
    Promise.resolve(filter.organizationId?.equals(orgId) ? result() : null);

  beforeEach(async () => {
    resource = {
      _id: new Types.ObjectId(resourceId),
      name: 'Gjesteleilighet',
      isActive: true,
      imageUrls: ['https://old'],
      availableDays: [],
      availableTimeStart: '08:00',
      availableTimeEnd: '22:00',
      save: jest.fn(),
    };
    resourceFindOne = jest.fn(inOrg(() => resource));
    resourceFindOneAndUpdate = jest.fn(inOrg(() => resource));
    s3 = { uploadFile: jest.fn().mockResolvedValue('https://new') };
    resourceCreate = jest.fn();
    assertBuildingInConcept = jest.fn();
    bookings = [];
    blocks = [];
    const chain = (result: () => unknown) => {
      const q: any = {};
      for (const m of ['populate', 'sort']) q[m] = jest.fn(() => q);
      q.exec = jest.fn(() => Promise.resolve(result()));
      return q;
    };
    bookingFind = jest.fn(() => chain(() => bookings));
    bookingFindOne = jest.fn().mockResolvedValue(null);
    blockFind = jest.fn(() => chain(() => blocks));
    blockCreate = jest.fn(async (doc) => ({ _id: new Types.ObjectId(), ...doc }));
    blockDeleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
    blockDeleteMany = jest.fn().mockResolvedValue({ deletedCount: 0 });
    resourceDeleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
    bookingExists = jest.fn().mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResourcesService,
        {
          provide: getModelToken(Resource.name),
          useValue: {
            findOne: resourceFindOne,
            findOneAndUpdate: resourceFindOneAndUpdate,
            create: resourceCreate,
            deleteOne: resourceDeleteOne,
          },
        },
        {
          provide: getModelToken(ResourceBlock.name),
          useValue: { find: blockFind, create: blockCreate, deleteOne: blockDeleteOne, deleteMany: blockDeleteMany },
        },
        { provide: getModelToken(Booking.name), useValue: { find: bookingFind, findOne: bookingFindOne, exists: bookingExists } },
        { provide: S3Service, useValue: s3 },
        { provide: ConceptsService, useValue: { assertConceptInOrg: jest.fn(), assertBuildingInConcept } },
      ],
    }).compile();

    service = module.get(ResourcesService);
  });

  describe('foreign-org ids read as not found', () => {
    it('GET by id', async () => {
      await expect(service.findById(resourceId, otherOrgId)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('availability', async () => {
      await expect(service.getAvailability(resourceId, otherOrgId, new Date(), new Date())).rejects.toBeInstanceOf(NotFoundException);
    });

    it('PATCH', async () => {
      await expect(service.update(resourceId, otherOrgId, { name: 'x' } as any)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('remove, without deleting anything', async () => {
      await expect(service.remove(resourceId, otherOrgId)).rejects.toBeInstanceOf(NotFoundException);
      expect(resourceDeleteOne).not.toHaveBeenCalled();
      expect(blockDeleteMany).not.toHaveBeenCalled();
    });

    it('add and remove images', async () => {
      await expect(service.addImages(resourceId, otherOrgId, ['https://x'])).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.removeImage(resourceId, otherOrgId, 'https://old')).rejects.toBeInstanceOf(NotFoundException);
      expect(resource.save).not.toHaveBeenCalled();
    });

    it('image upload, without writing to S3', async () => {
      await expect(service.uploadImage(resourceId, otherOrgId, { originalname: 'a.png' } as any)).rejects.toBeInstanceOf(NotFoundException);
      expect(s3.uploadFile).not.toHaveBeenCalled();
    });

    it('a malformed id, without writing to S3', async () => {
      await expect(service.uploadImage('nope', orgId, {} as any)).rejects.toBeInstanceOf(NotFoundException);
      expect(resourceFindOne).not.toHaveBeenCalled();
      expect(s3.uploadFile).not.toHaveBeenCalled();
    });
  });

  describe('own organisation', () => {
    it('update filters by organisation', async () => {
      await service.update(resourceId, orgId, { name: 'x' } as any);
      expect(resourceFindOneAndUpdate.mock.calls[0][0]).toEqual(ownFilter);
    });

    it('remove deletes the resource and its blocked days', async () => {
      await service.remove(resourceId, orgId);
      const scope = { resourceId: resource._id, organizationId: new Types.ObjectId(orgId) };
      expect(bookingExists).toHaveBeenCalledWith(scope);
      expect(blockDeleteMany).toHaveBeenCalledWith(scope);
      expect(resourceDeleteOne).toHaveBeenCalledWith(ownFilter);
    });

    it('remove refuses a resource with bookings and deletes nothing', async () => {
      bookingExists.mockResolvedValue({ _id: new Types.ObjectId() });
      await expect(service.remove(resourceId, orgId)).rejects.toBeInstanceOf(ConflictException);
      expect(blockDeleteMany).not.toHaveBeenCalled();
      expect(resourceDeleteOne).not.toHaveBeenCalled();
    });

    it('uploads the image after loading the resource and attaches it', async () => {
      const result = await service.uploadImage(resourceId, orgId, { originalname: 'a.png' } as any);
      expect(resourceFindOne.mock.calls[0][0]).toEqual(ownFilter);
      expect(s3.uploadFile).toHaveBeenCalledWith(expect.anything(), `public/resources/${resourceId}/images`);
      expect(result.imageUrls).toEqual(['https://old', 'https://new']);
      expect(resource.save).toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('rejects a building outside the caller\'s organisation or concept when a concept is also sent', async () => {
      const conceptId = new Types.ObjectId().toString();
      const buildingId = new Types.ObjectId().toString();
      assertBuildingInConcept.mockRejectedValue(new NotFoundException('Building not found'));
      await expect(service.create(orgId, { name: 'R', conceptId, buildingId } as any)).rejects.toBeInstanceOf(NotFoundException);
      expect(assertBuildingInConcept).toHaveBeenCalledWith(buildingId, conceptId, orgId);
      expect(resourceCreate).not.toHaveBeenCalled();
    });
  });

  describe('calendar and blocked days', () => {
    const me = new Types.ObjectId();
    const neighbour = new Types.ObjectId();

    beforeEach(() => {
      bookings = [
        { _id: new Types.ObjectId(), userId: { _id: me, name: 'Meg' }, status: BookingStatus.CONFIRMED, startDate: new Date('2026-12-10T14:00:00Z'), endDate: new Date('2026-12-12T11:00:00Z') },
        { _id: new Types.ObjectId(), userId: { _id: neighbour, name: 'Nabo' }, status: BookingStatus.PENDING, startDate: new Date('2026-12-20T14:00:00Z'), endDate: new Date('2026-12-21T11:00:00Z') },
      ];
      blocks = [{ _id: new Types.ObjectId(), startDay: '2026-12-24', endDay: '2026-12-26', reason: 'Maling' }];
    });

    it('shows residents dates and status only, never who booked or why days are blocked', async () => {
      const calendar = await service.getCalendar(resourceId, orgId, '2026-12-01', '2026-12-31', { userId: me.toString(), isBoard: false });
      expect(calendar.bookings).toEqual([
        { start: bookings[0].startDate, end: bookings[0].endDate, status: BookingStatus.CONFIRMED, isMine: true },
        { start: bookings[1].startDate, end: bookings[1].endDate, status: BookingStatus.PENDING, isMine: false },
      ]);
      expect(calendar.blocks).toEqual([{ id: blocks[0]._id.toString(), startDay: '2026-12-24', endDay: '2026-12-26' }]);
    });

    it('names the unregistered tenant on a host booking, and it is not the host\'s own', async () => {
      bookings[0].bookedForName = 'Ola Hansen';
      const asHost = await service.getCalendar(resourceId, orgId, '2026-12-01', '2026-12-31', { userId: me.toString(), isBoard: true });
      expect(asHost.bookings[0]).toEqual(expect.objectContaining({ bookedForName: 'Ola Hansen', isMine: false }));
      const asResident = await service.getCalendar(resourceId, orgId, '2026-12-01', '2026-12-31', { userId: 'x', isBoard: false });
      expect(asResident.bookings[0].bookedForName).toBeUndefined();
    });

    it('shows admins the booking id, booker and block reason', async () => {
      const calendar = await service.getCalendar(resourceId, orgId, '2026-12-01', '2026-12-31', { userId: 'x', isBoard: true });
      expect(calendar.bookings[1]).toEqual(expect.objectContaining({ id: bookings[1]._id.toString(), userName: 'Nabo' }));
      expect(calendar.blocks[0].reason).toBe('Maling');
    });

    it('queries holding bookings and blocks inside the organisation and the Oslo day range', async () => {
      await service.getCalendar(resourceId, orgId, '2026-12-01', '2026-12-31', { userId: 'x', isBoard: false });
      expect(bookingFind.mock.calls[0][0]).toEqual({
        organizationId: new Types.ObjectId(orgId),
        resourceId: resource._id,
        status: { $in: [BookingStatus.CONFIRMED, BookingStatus.PENDING] },
        startDate: { $lt: new Date('2026-12-31T23:00:00Z') },
        endDate: { $gt: new Date('2026-11-30T23:00:00Z') },
      });
      expect(blockFind.mock.calls[0][0]).toEqual(expect.objectContaining({ startDay: { $lte: '2026-12-31' }, endDay: { $gte: '2026-12-01' } }));
    });

    it('rejects bad ranges and foreign resources', async () => {
      const viewer = { userId: 'x', isBoard: false };
      await expect(service.getCalendar(resourceId, orgId, '2026-12-31', '2026-12-01', viewer)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.getCalendar(resourceId, orgId, '2026-02-30', '2026-03-01', viewer)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.getCalendar(resourceId, orgId, '2026-01-01', '2027-12-31', viewer)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.getCalendar(resourceId, otherOrgId, '2026-12-01', '2026-12-31', viewer)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('blocks days when no confirmed booking is in the way', async () => {
      const userId = new Types.ObjectId().toString();
      await service.createBlock(resourceId, orgId, userId, { startDay: '2026-12-24', endDay: '2026-12-26', reason: 'Maling' });
      expect(bookingFindOne.mock.calls[0][0]).toEqual(expect.objectContaining({ status: BookingStatus.CONFIRMED }));
      expect(blockCreate).toHaveBeenCalledWith(expect.objectContaining({
        organizationId: new Types.ObjectId(orgId),
        resourceId: resource._id,
        startDay: '2026-12-24',
        endDay: '2026-12-26',
        createdBy: new Types.ObjectId(userId),
      }));
    });

    it('refuses to block over a confirmed booking', async () => {
      bookingFindOne.mockResolvedValue(bookings[0]);
      await expect(service.createBlock(resourceId, orgId, new Types.ObjectId().toString(), { startDay: '2026-12-11', endDay: '2026-12-11' })).rejects.toBeInstanceOf(BadRequestException);
      expect(blockCreate).not.toHaveBeenCalled();
    });

    it('refuses an end before the start, and foreign resources', async () => {
      const userId = new Types.ObjectId().toString();
      await expect(service.createBlock(resourceId, orgId, userId, { startDay: '2026-12-26', endDay: '2026-12-24' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.createBlock(resourceId, otherOrgId, userId, { startDay: '2026-12-24', endDay: '2026-12-24' })).rejects.toBeInstanceOf(NotFoundException);
      expect(blockCreate).not.toHaveBeenCalled();
    });

    it('deletes a block only within the organisation and resource', async () => {
      const blockId = new Types.ObjectId().toString();
      await service.deleteBlock(resourceId, blockId, orgId);
      expect(blockDeleteOne).toHaveBeenCalledWith({
        _id: new Types.ObjectId(blockId),
        resourceId: new Types.ObjectId(resourceId),
        organizationId: new Types.ObjectId(orgId),
      });
      blockDeleteOne.mockResolvedValue({ deletedCount: 0 });
      await expect(service.deleteBlock(resourceId, blockId, otherOrgId)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.deleteBlock(resourceId, 'nope', orgId)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
