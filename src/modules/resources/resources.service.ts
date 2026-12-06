import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, QueryFilter } from 'mongoose';
import { Resource, ResourceDocument } from './schemas/resource.schema';
import { ResourceBlock, ResourceBlockDocument } from './schemas/resource-block.schema';
import { Booking, BookingDocument, BookingStatus } from '../bookings/schemas/booking.schema';
import {
  CreateResourceDto,
  UpdateResourceDto,
  ResourceQueryDto,
  CreateResourceBlockDto,
} from './dto';
import {
  DATE_HOLDING_STATUSES,
  MAX_CALENDAR_DAYS,
  dayCount,
  isYmd,
  osloDayRange,
} from './resource-calendar';
import { PaginatedResponseDto } from '../../common/dto/pagination.dto';
import { S3Service } from '../../shared/services/s3.service';
import { ConceptsService } from '../concepts/concepts.service';
import { findInOrg, inOrg } from '../../common/schemas/tenant';

export interface TimeSlot {
  start: Date;
  end: Date;
  available: boolean;
}

/** A booking as the calendar shows it. Admins also get the id and who booked. */
export interface CalendarBooking {
  start: Date;
  end: Date;
  status: BookingStatus;
  isMine: boolean;
  id?: string;
  userName?: string;
  bookedForName?: string;
}

/** A blocked day range. Admins also get the internal reason. */
export interface CalendarBlock {
  id: string;
  startDay: string;
  endDay: string;
  reason?: string;
}

export interface ResourceCalendar {
  bookings: CalendarBooking[];
  blocks: CalendarBlock[];
}

export interface CalendarViewer {
  userId: string;
  isBoard: boolean;
}

@Injectable()
export class ResourcesService {
  private readonly logger = new Logger(ResourcesService.name);

  constructor(
    @InjectModel(Resource.name)
    private readonly resourceModel: Model<ResourceDocument>,
    @InjectModel(ResourceBlock.name)
    private readonly blockModel: Model<ResourceBlockDocument>,
    @InjectModel(Booking.name)
    private readonly bookingModel: Model<BookingDocument>,
    private readonly s3Service: S3Service,
    private readonly conceptsService: ConceptsService,
  ) {}

  /**
   * Create a new resource (board only)
   */
  async create(
    organizationId: string,
    createDto: CreateResourceDto,
  ): Promise<ResourceDocument> {
    if (!createDto.buildingId && !createDto.conceptId) {
      throw new BadRequestException(
        'Either a building or a concept must be provided.',
      );
    }

    let conceptObjectId: Types.ObjectId | null = null;
    if (createDto.conceptId) {
      await this.conceptsService.assertConceptInOrg(
        createDto.conceptId,
        organizationId,
      );
      if (createDto.buildingId) {
        await this.conceptsService.assertBuildingInConcept(
          createDto.buildingId,
          createDto.conceptId,
          organizationId,
        );
      }
      conceptObjectId = new Types.ObjectId(createDto.conceptId);
    } else if (createDto.buildingId) {
      conceptObjectId = await this.conceptsService.findConceptIdForBuilding(
        createDto.buildingId,
        organizationId,
      );
    }

    const { galleryKey, ...rest } = createDto;

    const resource = await this.resourceModel.create({
      ...rest,
      ...(rest.buildingId
        ? { buildingId: new Types.ObjectId(rest.buildingId) }
        : {}),
      ...(conceptObjectId ? { conceptId: conceptObjectId } : {}),
      organizationId: new Types.ObjectId(organizationId),
      isConceptWide: rest.isConceptWide ?? false,
      ...(galleryKey && {
        imageUrls: [this.s3Service.buildGalleryImageUrl(galleryKey)],
      }),
    });

    this.logger.log(`Resource created: ${resource.name} (${resource._id})`);
    return resource;
  }

  /**
   * Find all resources with pagination and filters
   */
  async findAll(
    organizationId: string,
    query: ResourceQueryDto,
  ): Promise<PaginatedResponseDto<ResourceDocument>> {
    const {
      page = 1,
      limit = 20,
      sortBy = 'name',
      sortOrder = 'asc',
      type,
      isActive,
    } = query;

    const skip = (page - 1) * limit;

    // Build filter query
    const filter: QueryFilter<ResourceDocument> = {
      organizationId: new Types.ObjectId(organizationId),
    };

    if (type) {
      filter.type = type;
    }

    if (typeof isActive === 'boolean') {
      filter.isActive = isActive;
    } else {
      // Default to active resources only
      filter.isActive = true;
    }

    // Concept-scoped filter (see PostsService.findAll for the full rationale).
    let scopeConceptId: Types.ObjectId | null = null;
    if (query.conceptId) {
      scopeConceptId = new Types.ObjectId(query.conceptId);
    } else if (query.buildingId) {
      const derived = await this.conceptsService.findConceptIdForBuilding(
        query.buildingId,
        organizationId,
      );
      scopeConceptId = derived ?? null;
      if (!derived) {
        this.logger.warn(
          `Building ${query.buildingId} has no conceptId; ` +
            `concept-wide resources will be omitted from this query`,
        );
      }
    }

    if (query.buildingId) {
      if (scopeConceptId) {
        filter.conceptId = scopeConceptId;
        filter.$or = [
          { buildingId: new Types.ObjectId(query.buildingId) },
          { isConceptWide: true },
        ];
      } else {
        filter.buildingId = new Types.ObjectId(query.buildingId);
      }
    } else if (scopeConceptId) {
      filter.conceptId = scopeConceptId;
    }

    const [resources, total] = await Promise.all([
      this.resourceModel
        .find(filter)
        .sort({ [sortBy]: sortOrder === 'desc' ? -1 : 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.resourceModel.countDocuments(filter),
    ]);

    return new PaginatedResponseDto(resources, total, page, limit);
  }

  /**
   * Find resource by ID
   */
  async findById(resourceId: string, orgId: string): Promise<ResourceDocument> {
    const resource = await findInOrg(this.resourceModel, resourceId, orgId, null, 'Resource');

    if (!resource) {
      throw new NotFoundException('Resource not found');
    }

    return resource;
  }

  /**
   * Update resource (board only)
   */
  async update(
    resourceId: string,
    orgId: string,
    updateDto: UpdateResourceDto,
  ): Promise<ResourceDocument> {
    const resource = await this.resourceModel.findOneAndUpdate(
      inOrg(resourceId, orgId, 'Resource'),
      { $set: updateDto },
      { new: true, runValidators: true },
    );

    if (!resource) {
      throw new NotFoundException('Resource not found');
    }

    this.logger.log(`Resource updated: ${resource.name} (${resourceId})`);
    return resource;
  }

  /**
   * Add images to resource
   */
  async addImages(
    resourceId: string,
    orgId: string,
    imageUrls: string[],
  ): Promise<ResourceDocument> {
    const resource = await this.findById(resourceId, orgId);
    return this.appendImages(resource, imageUrls);
  }

  /**
   * Upload an image file and attach it. The resource is loaded (and scoped to
   * the caller's organisation) first, so a foreign or unknown id never writes
   * to S3.
   */
  async uploadImage(
    resourceId: string,
    orgId: string,
    file: Express.Multer.File,
  ): Promise<ResourceDocument> {
    const resource = await this.findById(resourceId, orgId);
    const imageUrl = await this.s3Service.uploadFile(
      file,
      `public/resources/${resource._id.toString()}/images`,
    );
    return this.appendImages(resource, [imageUrl]);
  }

  private async appendImages(
    resource: ResourceDocument,
    imageUrls: string[],
  ): Promise<ResourceDocument> {
    const resourceId = resource._id.toString();

    // Add new images, avoiding duplicates
    const existingUrls = new Set(resource.imageUrls.map((url) => url));
    const newUrls = imageUrls.filter((url) => !existingUrls.has(url));

    resource.imageUrls = [...resource.imageUrls, ...newUrls];
    await resource.save();

    this.logger.log(`Added ${newUrls.length} images to resource ${resourceId}`);
    return resource;
  }

  /**
   * Remove image from resource
   */
  async removeImage(
    resourceId: string,
    orgId: string,
    imageUrl: string,
  ): Promise<ResourceDocument> {
    const resource = await this.findById(resourceId, orgId);

    resource.imageUrls = resource.imageUrls.filter((url) => url !== imageUrl);
    await resource.save();

    this.logger.log(`Removed image from resource ${resourceId}`);
    return resource;
  }

  /**
   * Delete a resource for good, with its blocked days. A resource with any booking (past,
   * pending or cancelled) is kept so booking history stays intact: hide it instead.
   */
  async remove(resourceId: string, orgId: string): Promise<void> {
    const filter = inOrg<ResourceDocument>(resourceId, orgId, 'Resource');
    const resource = await this.resourceModel.findOne(filter);
    if (!resource) {
      throw new NotFoundException('Resource not found');
    }

    const scope = { resourceId: resource._id, organizationId: new Types.ObjectId(orgId) };
    if (await this.bookingModel.exists(scope)) {
      throw new ConflictException(
        'Ressursen har bookinger og kan ikke slettes. Skjul den for beboerne i stedet.',
      );
    }

    await this.blockModel.deleteMany(scope);
    await this.resourceModel.deleteOne(filter);
    this.logger.log(`Resource deleted: ${resource.name} (${resourceId})`);
  }

  /**
   * Get availability for a resource within a date range
   * Returns time slots with availability status
   */
  async getAvailability(
    resourceId: string,
    orgId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<TimeSlot[]> {
    const resource = await this.findById(resourceId, orgId);

    if (!resource.isActive) {
      throw new BadRequestException('Resource is not active');
    }

    // Validate date range
    if (endDate < startDate) {
      throw new BadRequestException('End date must be after start date');
    }

    // TODO: Check existing bookings for this resource
    // For now, return all time slots as available
    // This should be implemented when bookings module is created
    const slots: TimeSlot[] = [];
    const currentDate = new Date(startDate);

    while (currentDate <= endDate) {
      const dayOfWeek = currentDate.getDay();

      // Check if resource is available on this day
      const isAvailableDay =
        resource.availableDays.length === 0 ||
        resource.availableDays.includes(dayOfWeek);

      if (isAvailableDay) {
        // Create time slots for this day based on availableTimeStart and availableTimeEnd
        const [startHour, startMinute] = resource.availableTimeStart
          .split(':')
          .map(Number);
        const [endHour, endMinute] = resource.availableTimeEnd
          .split(':')
          .map(Number);

        const slotStart = new Date(currentDate);
        slotStart.setHours(startHour, startMinute, 0, 0);

        const slotEnd = new Date(currentDate);
        slotEnd.setHours(endHour, endMinute, 0, 0);

        slots.push({
          start: slotStart,
          end: slotEnd,
          available: true, // TODO: Check against existing bookings
        });
      }

      // Move to next day
      currentDate.setDate(currentDate.getDate() + 1);
      currentDate.setHours(0, 0, 0, 0);
    }

    return slots;
  }

  /**
   * Bookings and blocked days for a resource over [startDay, endDay] (Oslo days, inclusive).
   * Pending and confirmed bookings both hold their dates (see DATE_HOLDING_STATUSES).
   */
  async getCalendar(
    resourceId: string,
    orgId: string,
    startDay: string,
    endDay: string,
    viewer: CalendarViewer,
  ): Promise<ResourceCalendar> {
    if (!isYmd(startDay) || !isYmd(endDay)) {
      throw new BadRequestException('start and end must be valid YYYY-MM-DD dates');
    }
    if (endDay < startDay) {
      throw new BadRequestException('end must not be before start');
    }
    if (dayCount(startDay, endDay) > MAX_CALENDAR_DAYS) {
      throw new BadRequestException(`The range can be at most ${MAX_CALENDAR_DAYS} days`);
    }

    const resource = await this.findById(resourceId, orgId);
    const { start, end } = osloDayRange(startDay, endDay);

    const [bookings, blocks] = await Promise.all([
      this.bookingModel
        .find({
          organizationId: new Types.ObjectId(orgId),
          resourceId: resource._id,
          status: { $in: DATE_HOLDING_STATUSES },
          startDate: { $lt: end },
          endDate: { $gt: start },
        })
        .populate('userId', 'name')
        .sort({ startDate: 1 })
        .exec(),
      this.blockModel
        .find({
          organizationId: new Types.ObjectId(orgId),
          resourceId: resource._id,
          startDay: { $lte: endDay },
          endDay: { $gte: startDay },
        })
        .sort({ startDay: 1 })
        .exec(),
    ]);

    return {
      bookings: bookings.map((booking) => {
        const user = booking.userId as unknown as { _id?: Types.ObjectId; name?: string } | Types.ObjectId;
        const bookerId = user && '_id' in user && user._id ? user._id.toString() : user?.toString();
        return {
          start: booking.startDate,
          end: booking.endDate,
          status: booking.status,
          isMine: bookerId === viewer.userId && !booking.bookedForName,
          ...(viewer.isBoard
            ? {
                id: booking._id.toString(),
                userName: (user as { name?: string })?.name,
                ...(booking.bookedForName ? { bookedForName: booking.bookedForName } : {}),
              }
            : {}),
        };
      }),
      blocks: blocks.map((block) => ({
        id: block._id.toString(),
        startDay: block.startDay,
        endDay: block.endDay,
        ...(viewer.isBoard && block.reason ? { reason: block.reason } : {}),
      })),
    };
  }

  /**
   * Block whole days for a resource (board/admin). Refused when a confirmed booking
   * falls in the range: cancel that booking first. Pending requests in the range stay,
   * but can no longer be approved.
   */
  async createBlock(
    resourceId: string,
    orgId: string,
    userId: string,
    dto: CreateResourceBlockDto,
  ): Promise<ResourceBlockDocument> {
    if (!isYmd(dto.startDay) || !isYmd(dto.endDay)) {
      throw new BadRequestException('startDay and endDay must be valid YYYY-MM-DD dates');
    }
    if (dto.endDay < dto.startDay) {
      throw new BadRequestException('endDay must not be before startDay');
    }
    if (dayCount(dto.startDay, dto.endDay) > MAX_CALENDAR_DAYS) {
      throw new BadRequestException(`A block can be at most ${MAX_CALENDAR_DAYS} days`);
    }

    const resource = await this.findById(resourceId, orgId);
    const { start, end } = osloDayRange(dto.startDay, dto.endDay);

    const confirmed = await this.bookingModel.findOne({
      organizationId: new Types.ObjectId(orgId),
      resourceId: resource._id,
      status: BookingStatus.CONFIRMED,
      startDate: { $lt: end },
      endDate: { $gt: start },
    });
    if (confirmed) {
      throw new BadRequestException(
        'Det finnes en bekreftet booking i perioden. Avbestill den før du sperrer datoene.',
      );
    }

    const block = await this.blockModel.create({
      organizationId: new Types.ObjectId(orgId),
      resourceId: resource._id,
      startDay: dto.startDay,
      endDay: dto.endDay,
      reason: dto.reason,
      createdBy: new Types.ObjectId(userId),
    });

    this.logger.log(
      `Resource ${resourceId} blocked ${dto.startDay}..${dto.endDay} by ${userId}`,
    );
    return block;
  }

  /** Remove a block (board/admin). */
  async deleteBlock(resourceId: string, blockId: string, orgId: string): Promise<void> {
    if (!Types.ObjectId.isValid(blockId) || !Types.ObjectId.isValid(resourceId)) {
      throw new NotFoundException('Block not found');
    }
    const result = await this.blockModel.deleteOne({
      _id: new Types.ObjectId(blockId),
      resourceId: new Types.ObjectId(resourceId),
      organizationId: new Types.ObjectId(orgId),
    });
    if (result.deletedCount === 0) {
      throw new NotFoundException('Block not found');
    }
    this.logger.log(`Resource block removed: ${blockId}`);
  }
}
