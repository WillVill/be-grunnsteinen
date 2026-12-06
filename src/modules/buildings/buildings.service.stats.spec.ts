// concepts.service transitively imports the ESM-only `uuid` package — stub it out.
jest.mock('../concepts/concepts.service', () => ({
  ConceptsService: class ConceptsService {},
}));

import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { BuildingsService } from './buildings.service';
import { Building } from './schemas/building.schema';
import { User, UserRole } from '../users/schemas/user.schema';
import { TenantProfile } from '../tenant-profiles/schemas/tenant-profile.schema';
import { Apartment } from '../apartments/schemas/apartment.schema';
import { EmailService } from '../../shared/services/email.service';
import { TwilioService } from '../../shared/services/twilio.service';
import { ConceptsService } from '../concepts/concepts.service';
import { MessagesService } from '../messages/messages.service';

const orgId = '507f1f77bcf86cd799439011';
const buildingId = '507f1f77bcf86cd799439013';
const admin = {
  userId: '507f1f77bcf86cd799439012',
  role: UserRole.ADMIN,
  organizationId: orgId,
  buildingIds: [buildingId],
} as any;

describe('BuildingsService.getBuildingStats apartments', () => {
  it('counts an apartment as lived in when it has a registered user or a tenant profile', async () => {
    const profileApartment = new Types.ObjectId();
    const apartmentCount = jest.fn().mockResolvedValueOnce(134).mockResolvedValueOnce(70);
    const tenantProfileModel: any = {
      distinct: jest.fn().mockResolvedValue([profileApartment]),
      countDocuments: jest.fn().mockResolvedValue(0),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BuildingsService,
        { provide: getModelToken(Building.name), useValue: { findOne: jest.fn().mockResolvedValue({ _id: buildingId }) } },
        {
          provide: getModelToken(User.name),
          useValue: { countDocuments: jest.fn().mockResolvedValue(0), aggregate: jest.fn().mockResolvedValue([]) },
        },
        { provide: getModelToken(TenantProfile.name), useValue: tenantProfileModel },
        { provide: getModelToken(Apartment.name), useValue: { countDocuments: apartmentCount } },
        { provide: EmailService, useValue: {} },
        { provide: TwilioService, useValue: {} },
        { provide: ConceptsService, useValue: {} },
        { provide: MessagesService, useValue: {} },
      ],
    }).compile();

    const stats = await module.get(BuildingsService).getBuildingStats(admin, buildingId);

    expect(stats).toMatchObject({ totalApartments: 134, occupiedApartments: 70 });
    const scope = {
      buildingId: new Types.ObjectId(buildingId),
      organizationId: new Types.ObjectId(orgId),
      isActive: { $ne: false },
    };
    expect(tenantProfileModel.distinct).toHaveBeenCalledWith('apartmentId', {
      buildingId: scope.buildingId,
      organizationId: scope.organizationId,
    });
    expect(apartmentCount).toHaveBeenNthCalledWith(1, scope);
    expect(apartmentCount).toHaveBeenNthCalledWith(2, {
      ...scope,
      $or: [{ 'tenantIds.0': { $exists: true } }, { _id: { $in: [profileApartment] } }],
    });
  });
});
