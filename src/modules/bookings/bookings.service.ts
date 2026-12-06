import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, QueryFilter } from 'mongoose';
import { Booking, BookingDocument, BookingStatus } from './schemas/booking.schema';
import { Resource, ResourceDocument } from '../resources/schemas/resource.schema';
import {
  ResourceBlock,
  ResourceBlockDocument,
} from '../resources/schemas/resource-block.schema';
import {
  approvalMessage,
  cancellationDeadline,
  formatHours,
  hostBookingMessage,
} from './approval-message';
import {
  TenantProfile,
  TenantProfileDocument,
} from '../tenant-profiles/schemas/tenant-profile.schema';
import {
  DATE_HOLDING_STATUSES,
  blocksOverlappingFilter,
} from '../resources/resource-calendar';
import { User, UserDocument, UserRole, isBoardOrAbove } from '../users/schemas/user.schema';
import {
  CreateHostBookingDto,
  CreateBookingDto,
  UpdateBookingDto,
  CancelBookingDto,
  BookingQueryDto,
} from './dto';
import { PaginatedResponseDto } from '../../common/dto/pagination.dto';
import {
  NotificationService,
  NotificationType,
} from '../../shared/services/notification.service';
import { EmailService, EmailUser } from '../../shared/services/email.service';
import { ConceptsService } from '../concepts/concepts.service';
import { refId } from '../../common/schemas/ref-id';
import { findInOrg, inOrg } from '../../common/schemas/tenant';

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    @InjectModel(Booking.name)
    private readonly bookingModel: Model<BookingDocument>,
    @InjectModel(Resource.name)
    private readonly resourceModel: Model<ResourceDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(ResourceBlock.name)
    private readonly blockModel: Model<ResourceBlockDocument>,
    @InjectModel(TenantProfile.name)
    private readonly tenantProfileModel: Model<TenantProfileDocument>,
    private readonly notificationService: NotificationService,
    private readonly emailService: EmailService,
    private readonly conceptsService: ConceptsService,
  ) {}

  /**
   * Create a new booking
   */
  async create(
    userId: string,
    orgId: string,
    dto: CreateBookingDto,
  ): Promise<BookingDocument> {
    // Fetch resource — only resources in the caller's organisation can be booked
    const resource = await findInOrg(this.resourceModel, dto.resourceId, orgId, null, 'Resource');
    if (!resource) {
      throw new NotFoundException('Resource not found');
    }

    // Verify resource is active
    if (!resource.isActive) {
      throw new BadRequestException('Resource is not active');
    }

    // Validate availability
    const isAvailable = await this.checkAvailability(
      dto.resourceId,
      dto.startDate,
      dto.endDate,
    );
    if (!isAvailable) {
      throw new BadRequestException(
        'Resource is not available for the selected dates',
      );
    }

    // Calculate total price
    const totalPrice = this.calculatePrice(
      resource,
      dto.startDate,
      dto.endDate,
    );

    // Determine initial status based on requiresApproval
    const initialStatus = resource.requiresApproval
      ? BookingStatus.PENDING
      : BookingStatus.CONFIRMED;

    // Create booking – buildingId/conceptId are derived from the resource.
    const booking = await this.bookingModel.create({
      organizationId: new Types.ObjectId(orgId),
      resourceId: new Types.ObjectId(dto.resourceId),
      ...(resource.buildingId ? { buildingId: resource.buildingId } : {}),
      ...(resource.conceptId ? { conceptId: resource.conceptId } : {}),
      userId: new Types.ObjectId(userId),
      startDate: dto.startDate,
      endDate: dto.endDate,
      status: initialStatus,
      totalPrice,
      currency: resource.currency,
      notes: dto.notes,
    });

    this.logger.log(`Booking created: ${booking._id} by user ${userId}`);

    // Populate booking for response
    const populatedBooking = await this.bookingModel
      .findById(booking._id)
      .populate('resourceId', 'name type cancellationDeadlineHours')
      .populate('userId', 'name email')
      .exec();

    // Send confirmation email and notification
    const user = await this.userModel.findById(userId);
    if (user) {
      const emailUser: EmailUser = {
        _id: user._id.toString(),
        email: user.email,
        firstName: user.name.split(' ')[0],
        lastName: user.name.split(' ').slice(1).join(' ') || '',
      };

      if (initialStatus === BookingStatus.CONFIRMED) {
        // Send confirmation email
        await this.emailService
          .sendBookingConfirmation(emailUser, {
            _id: booking._id.toString(),
            resource: { name: resource.name },
            startTime: dto.startDate,
            endTime: dto.endDate,
          })
          .catch((error) => {
            this.logger.error('Failed to send booking confirmation email', error);
          });

        // Create notification
        await this.notificationService
          .createNotification(
            userId,
            NotificationType.BOOKING_CONFIRMED,
            'Booking bekreftet',
            `Bookingen din av «${resource.name}» er bekreftet`,
            `/bookings/${booking._id}`,
            false,
            emailUser,
          )
          .catch((error) => {
            this.logger.error('Failed to create booking notification', error);
          });
      } else {
        // Send pending notification
        await this.notificationService
          .createNotification(
            userId,
            NotificationType.BOOKING_CONFIRMED,
            'Forespørsel mottatt',
            `Vi har mottatt bookingforespørselen din for «${resource.name}». Bookingen er først bekreftet når husvert har godkjent forespørselen din.`,
            `/bookings/${booking._id}`,
            false,
            emailUser,
          )
          .catch((error) => {
            this.logger.error('Failed to create booking notification', error);
          });
      }
    }

    return populatedBooking!;
  }

  /**
   * The house host books a resource for a tenant (board/admin). Confirmed straight away.
   * A registered tenant gets the booking on their own account; for an unregistered tenant
   * (a tenant profile without a user) it is stored on the host's account with
   * `tenantProfileId` and `bookedForName`, and the tenant is emailed if the profile has
   * an address.
   */
  async createForTenant(
    hostId: string,
    orgId: string,
    dto: CreateHostBookingDto,
  ): Promise<BookingDocument> {
    if (!!dto.userId === !!dto.tenantProfileId) {
      throw new BadRequestException('Give exactly one of userId and tenantProfileId');
    }

    const resource = await findInOrg(this.resourceModel, dto.resourceId, orgId, null, 'Resource');
    if (!resource) {
      throw new NotFoundException('Resource not found');
    }
    if (!resource.isActive) {
      throw new BadRequestException('Resource is not active');
    }

    // Resolve who the booking is for.
    let tenantUser: UserDocument | null = null;
    let profile: TenantProfileDocument | null = null;
    if (dto.tenantProfileId) {
      profile = await findInOrg(this.tenantProfileModel, dto.tenantProfileId, orgId, null, 'TenantProfile');
      if (!profile) {
        throw new NotFoundException('Tenant not found');
      }
    }
    const tenantUserId = dto.userId ?? profile?.userId?.toString();
    if (tenantUserId) {
      tenantUser = await this.userModel.findOne({
        _id: new Types.ObjectId(tenantUserId),
        organizationId: new Types.ObjectId(orgId),
        isActive: true,
        isDeleted: { $ne: true },
      });
      if (!tenantUser && dto.userId) {
        throw new NotFoundException('Tenant not found');
      }
    }

    const isAvailable = await this.checkAvailability(dto.resourceId, dto.startDate, dto.endDate);
    if (!isAvailable) {
      throw new BadRequestException('Resource is not available for the selected dates');
    }

    const bookedForName = !tenantUser && profile
      ? [profile.firstName, profile.lastName].filter(Boolean).join(' ')
      : undefined;

    const booking = await this.bookingModel.create({
      organizationId: new Types.ObjectId(orgId),
      resourceId: resource._id,
      ...(resource.buildingId ? { buildingId: resource.buildingId } : {}),
      ...(resource.conceptId ? { conceptId: resource.conceptId } : {}),
      userId: tenantUser ? tenantUser._id : new Types.ObjectId(hostId),
      createdBy: new Types.ObjectId(hostId),
      ...(profile ? { tenantProfileId: profile._id } : {}),
      ...(bookedForName ? { bookedForName } : {}),
      startDate: dto.startDate,
      endDate: dto.endDate,
      status: BookingStatus.CONFIRMED,
      totalPrice: this.calculatePrice(resource, dto.startDate, dto.endDate),
      currency: resource.currency,
      notes: dto.notes,
    });

    this.logger.log(
      `Booking ${booking._id} made by host ${hostId} for ${tenantUser ? `user ${tenantUser._id}` : `tenant profile ${profile?._id}`}`,
    );

    const text = hostBookingMessage(resource, dto.startDate, dto.endDate);
    const emailBooking = {
      _id: booking._id.toString(),
      resource: { name: resource.name },
      startTime: dto.startDate,
      endTime: dto.endDate,
    };

    if (tenantUser) {
      const emailUser: EmailUser = {
        _id: tenantUser._id.toString(),
        email: tenantUser.email,
        firstName: tenantUser.name.split(' ')[0],
        lastName: tenantUser.name.split(' ').slice(1).join(' ') || '',
      };
      await this.emailService
        .sendBookingConfirmation(emailUser, emailBooking, { heading: text.title, note: text.message })
        .catch((error) => this.logger.error('Failed to send host booking email', error));
      await this.notificationService
        .createNotification(
          tenantUser._id.toString(),
          NotificationType.BOOKING_CONFIRMED,
          text.title,
          text.message,
          `/bookings/${booking._id}`,
          false,
          emailUser,
        )
        .catch((error) => this.logger.error('Failed to create host booking notification', error));
    } else if (profile?.email) {
      // No account: no preferences link and no "Se booking" button they could not open.
      await this.emailService
        .sendBookingConfirmation(
          { _id: '', email: profile.email, firstName: profile.firstName, lastName: profile.lastName ?? '' },
          emailBooking,
          { heading: text.title, note: text.message, showBookingLink: false },
        )
        .catch((error) => this.logger.error('Failed to send host booking email', error));
    }

    return this.bookingModel
      .findById(booking._id)
      .populate('resourceId', 'name type cancellationDeadlineHours')
      .populate('userId', 'name email')
      .exec() as Promise<BookingDocument>;
  }

  /**
   * Find all bookings with pagination and filters
   */
  async findAll(
    orgId: string,
    userId: string,
    query: BookingQueryDto,
    isBoard: boolean,
  ): Promise<PaginatedResponseDto<BookingDocument>> {
    const {
      page = 1,
      limit = 20,
      sortBy = 'startDate',
      sortOrder = 'desc',
      resourceId,
      status,
      startDateFrom,
      startDateTo,
      userId: filterUserId,
    } = query;

    const skip = (page - 1) * limit;

    // Build filter query
    const filter: QueryFilter<BookingDocument> = {
      organizationId: new Types.ObjectId(orgId),
    };

    // Board can see all, users see only their own
    if (!isBoard) {
      filter.userId = new Types.ObjectId(userId);
    } else if (filterUserId) {
      filter.userId = new Types.ObjectId(filterUserId);
    }

    if (resourceId) {
      filter.resourceId = new Types.ObjectId(resourceId);
    }

    if (status) {
      filter.status = status;
    }

    // Concept-scoped filter: prefer explicit conceptId, otherwise derive from
    // buildingId for consistency with the other content services. Bookings do
    // not have an "isConceptWide" notion, so we never expand the scope.
    let scopeConceptId: Types.ObjectId | null = null;
    if (query.conceptId) {
      scopeConceptId = new Types.ObjectId(query.conceptId);
    } else if (query.buildingId) {
      const derived = await this.conceptsService.findConceptIdForBuilding(
        query.buildingId,
        orgId,
      );
      scopeConceptId = derived ?? null;
    }
    if (scopeConceptId) {
      filter.conceptId = scopeConceptId;
    }
    if (query.buildingId) {
      filter.buildingId = new Types.ObjectId(query.buildingId);
    }

    if (startDateFrom || startDateTo) {
      filter.startDate = {};
      if (startDateFrom) {
        filter.startDate.$gte = startDateFrom;
      }
      if (startDateTo) {
        filter.startDate.$lte = startDateTo;
      }
    }

    const [bookings, total] = await Promise.all([
      this.bookingModel
        .find(filter)
        .populate('resourceId', 'name type cancellationDeadlineHours')
        .populate('userId', 'name email avatarUrl avatarColor')
        .sort({ [sortBy]: sortOrder === 'desc' ? -1 : 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.bookingModel.countDocuments(filter),
    ]);

    return new PaginatedResponseDto(bookings, total, page, limit);
  }

  /**
   * Find booking by ID with access verification and org scope
   */
  async findById(
    bookingId: string,
    userId: string,
    isBoard: boolean,
    orgId: string,
  ): Promise<BookingDocument> {
    const booking = await findInOrg(this.bookingModel, bookingId, orgId, null, 'Booking')
      .populate('resourceId', 'name type description imageUrls cancellationDeadlineHours')
      .populate('userId', 'name email avatarUrl avatarColor')
      .populate('cancelledBy', 'name email')
      .exec();

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    // Verify access rights
    const isOwner = refId(booking.userId) === userId;
    if (!isOwner && !isBoard) {
      throw new ForbiddenException('You do not have access to this booking');
    }

    return booking;
  }

  /**
   * Find current user's bookings
   */
  async findUserBookings(
    userId: string,
    orgId: string,
    query: BookingQueryDto,
  ): Promise<PaginatedResponseDto<BookingDocument>> {
    const {
      page = 1,
      limit = 20,
      sortBy = 'startDate',
      sortOrder = 'desc',
      resourceId,
      status,
      startDateFrom,
      startDateTo,
    } = query;

    const skip = (page - 1) * limit;

    // Build filter query — scope by org + user
    const filter: QueryFilter<BookingDocument> = {
      organizationId: new Types.ObjectId(orgId),
      userId: new Types.ObjectId(userId),
      // Bookings the host made for an unregistered tenant sit on the host's account
      // but are not the host's own.
      bookedForName: { $exists: false },
    };

    if (resourceId) {
      filter.resourceId = new Types.ObjectId(resourceId);
    }

    if (status) {
      filter.status = status;
    }

    if (startDateFrom || startDateTo) {
      filter.startDate = {};
      if (startDateFrom) {
        filter.startDate.$gte = startDateFrom;
      }
      if (startDateTo) {
        filter.startDate.$lte = startDateTo;
      }
    }

    const [bookings, total] = await Promise.all([
      this.bookingModel
        .find(filter)
        .populate('resourceId', 'name type cancellationDeadlineHours')
        .populate('userId', 'name email avatarUrl avatarColor')
        .sort({ [sortBy]: sortOrder === 'desc' ? -1 : 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.bookingModel.countDocuments(filter),
    ]);

    return new PaginatedResponseDto(bookings, total, page, limit);
  }

  /**
   * Approve booking (board only)
   */
  async approve(
    bookingId: string,
    adminId: string,
    orgId: string,
  ): Promise<BookingDocument> {
    const booking = await findInOrg(this.bookingModel, bookingId, orgId, null, 'Booking');
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    if (booking.status !== BookingStatus.PENDING) {
      throw new BadRequestException('Only pending bookings can be approved');
    }

    // The dates may have been blocked, or (for requests made before pending requests
    // held their dates) confirmed for someone else, since the request was made.
    const isStillAvailable = await this.checkAvailability(
      booking.resourceId.toString(),
      booking.startDate,
      booking.endDate,
      bookingId,
      [BookingStatus.CONFIRMED],
    );
    if (!isStillAvailable) {
      throw new BadRequestException(
        'Datoene er ikke lenger ledige: de er sperret eller booket av noen andre. Avslå forespørselen.',
      );
    }

    // Update status
    booking.status = BookingStatus.CONFIRMED;
    await booking.save();

    this.logger.log(`Booking approved: ${bookingId} by admin ${adminId}`);

    // Notify user
    const user = await this.userModel.findById(booking.userId);
    const resource = await this.resourceModel.findById(booking.resourceId);
    if (user && resource) {
      const emailUser: EmailUser = {
        _id: user._id.toString(),
        email: user.email,
        firstName: user.name.split(' ')[0],
        lastName: user.name.split(' ').slice(1).join(' ') || '',
      };

      const approval = approvalMessage(resource, booking.startDate, booking.endDate);

      // The confirmation email carries the full approval text; it is transactional, so it
      // is sent whatever the email preferences say.
      await this.emailService
        .sendBookingConfirmation(
          emailUser,
          {
            _id: booking._id.toString(),
            resource: { name: resource.name },
            startTime: booking.startDate,
            endTime: booking.endDate,
          },
          { heading: approval.title, note: approval.message },
        )
        .catch((error) => {
          this.logger.error('Failed to send approval email', error);
        });

      // Create notification
      await this.notificationService
        .createNotification(
          booking.userId.toString(),
          NotificationType.BOOKING_CONFIRMED,
          approval.title,
          approval.message,
          `/bookings/${bookingId}`,
          // In-app and push only: the email above already says the same.
          false,
          emailUser,
        )
        .catch((error) => {
          this.logger.error('Failed to create approval notification', error);
        });
    }

    return this.bookingModel
      .findById(bookingId)
      .populate('resourceId', 'name type cancellationDeadlineHours')
      .populate('userId', 'name email avatarUrl avatarColor')
      .exec() as Promise<BookingDocument>;
  }

  /**
   * Reject booking (board only)
   */
  async reject(
    bookingId: string,
    adminId: string,
    orgId: string,
    reason?: string,
  ): Promise<BookingDocument> {
    const booking = await findInOrg(this.bookingModel, bookingId, orgId, null, 'Booking');
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    if (booking.status !== BookingStatus.PENDING) {
      throw new BadRequestException('Only pending bookings can be rejected');
    }

    // Update status
    booking.status = BookingStatus.CANCELLED;
    booking.cancelledAt = new Date();
    booking.cancelledBy = new Types.ObjectId(adminId);
    booking.cancellationReason = reason || 'Rejected by administrator';
    await booking.save();

    this.logger.log(`Booking rejected: ${bookingId} by admin ${adminId}`);

    // Notify user
    const user = await this.userModel.findById(booking.userId);
    const resource = await this.resourceModel.findById(booking.resourceId);
    if (user && resource) {
      const emailUser: EmailUser = {
        _id: user._id.toString(),
        email: user.email,
        firstName: user.name.split(' ')[0],
        lastName: user.name.split(' ').slice(1).join(' ') || '',
      };

      // Send cancellation email
      await this.emailService
        .sendBookingCancellation(emailUser, {
          _id: booking._id.toString(),
          resource: { name: resource.name },
          startTime: booking.startDate,
          endTime: booking.endDate,
        })
        .catch((error) => {
          this.logger.error('Failed to send rejection email', error);
        });

      // Create notification
      await this.notificationService
        .createNotification(
          booking.userId.toString(),
          NotificationType.BOOKING_CANCELLED,
          'Booking avslått',
          `Bookingen din av «${resource.name}» er avslått${reason ? `: ${reason}` : ''}`,
          `/bookings/${bookingId}`,
          true,
          emailUser,
        )
        .catch((error) => {
          this.logger.error('Failed to create rejection notification', error);
        });
    }

    return this.bookingModel
      .findById(bookingId)
      .populate('resourceId', 'name type cancellationDeadlineHours')
      .populate('userId', 'name email avatarUrl avatarColor')
      .exec() as Promise<BookingDocument>;
  }

  /**
   * Cancel booking
   */
  async cancel(
    bookingId: string,
    userId: string,
    orgId: string,
    reason?: string,
  ): Promise<BookingDocument> {
    const booking = await findInOrg(this.bookingModel, bookingId, orgId, null, 'Booking');
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    // Check if user can cancel (owner or board)
    const user = await this.userModel.findById(userId);
    const isOwner = booking.userId.toString() === userId;
    const isBoard = user && isBoardOrAbove(user.role);

    if (!isOwner && !isBoard) {
      throw new ForbiddenException('You do not have permission to cancel this booking');
    }

    // Check if booking can be cancelled
    if (booking.status === BookingStatus.CANCELLED) {
      throw new BadRequestException('Booking is already cancelled');
    }

    if (booking.status === BookingStatus.COMPLETED) {
      throw new BadRequestException('Cannot cancel a completed booking');
    }

    // Residents cannot cancel a confirmed booking after the room's deadline; the house host
    // can. A pending request can always be withdrawn.
    const resource = await this.resourceModel.findById(booking.resourceId);
    const deadline = cancellationDeadline(booking.startDate, resource?.cancellationDeadlineHours);
    if (!isBoard && booking.status === BookingStatus.CONFIRMED && deadline && new Date() > deadline) {
      throw new BadRequestException(
        `Fristen for avbestilling (${formatHours(resource.cancellationDeadlineHours)} før start) har gått ut. ` +
          'Kontakt husvert hvis du må avbestille.',
      );
    }

    // Update status
    booking.status = BookingStatus.CANCELLED;
    booking.cancelledAt = new Date();
    booking.cancelledBy = new Types.ObjectId(userId);
    booking.cancellationReason = reason;
    await booking.save();

    this.logger.log(`Booking cancelled: ${bookingId} by user ${userId}`);

    // Notify relevant parties
    const bookingUser = await this.userModel.findById(booking.userId);
    
    if (bookingUser && resource) {
      const emailUser: EmailUser = {
        _id: bookingUser._id.toString(),
        email: bookingUser.email,
        firstName: bookingUser.name.split(' ')[0],
        lastName: bookingUser.name.split(' ').slice(1).join(' ') || '',
      };

      // Send cancellation email
      await this.emailService
        .sendBookingCancellation(emailUser, {
          _id: booking._id.toString(),
          resource: { name: resource.name },
          startTime: booking.startDate,
          endTime: booking.endDate,
        })
        .catch((error) => {
          this.logger.error('Failed to send cancellation email', error);
        });

      // Create notification
      await this.notificationService
        .createNotification(
          booking.userId.toString(),
          NotificationType.BOOKING_CANCELLED,
          'Booking avlyst',
          `Bookingen din av «${resource.name}» er avlyst${reason ? `: ${reason}` : ''}`,
          `/bookings/${bookingId}`,
          true,
          emailUser,
        )
        .catch((error) => {
          this.logger.error('Failed to create cancellation notification', error);
        });
    }

    return this.bookingModel
      .findById(bookingId)
      .populate('resourceId', 'name type cancellationDeadlineHours')
      .populate('userId', 'name email avatarUrl avatarColor')
      .populate('cancelledBy', 'name email')
      .exec() as Promise<BookingDocument>;
  }

  /**
   * Update booking
   */
  async update(
    bookingId: string,
    userId: string,
    isBoard: boolean,
    orgId: string,
    dto: UpdateBookingDto,
  ): Promise<BookingDocument> {
    await this.findById(bookingId, userId, isBoard, orgId);

    // Users can only update notes, board can update adminNotes
    const updateData: Partial<BookingDocument> = {};
    if (dto.notes !== undefined) {
      updateData.notes = dto.notes;
    }
    if (isBoard && dto.adminNotes !== undefined) {
      updateData.adminNotes = dto.adminNotes;
    }

    const updatedBooking = await this.bookingModel.findOneAndUpdate(
      inOrg(bookingId, orgId, 'Booking'),
      { $set: updateData },
      { new: true },
    )
      .populate('resourceId', 'name type cancellationDeadlineHours')
      .populate('userId', 'name email avatarUrl avatarColor')
      .exec();

    this.logger.log(`Booking updated: ${bookingId}`);
    return updatedBooking!;
  }

  /**
   * Whether [startDate, endDate) is free for a resource: no overlapping booking in
   * `statuses` (by default pending and confirmed, which both hold their dates) and
   * no blocked day touched by the interval.
   */
  async checkAvailability(
    resourceId: string,
    startDate: Date,
    endDate: Date,
    excludeBookingId?: string,
    statuses: BookingStatus[] = DATE_HOLDING_STATUSES,
  ): Promise<boolean> {
    const overlapQuery: QueryFilter<BookingDocument> = {
      resourceId: new Types.ObjectId(resourceId),
      status: { $in: statuses },
      startDate: { $lt: endDate },
      endDate: { $gt: startDate },
    };

    if (excludeBookingId) {
      overlapQuery._id = { $ne: new Types.ObjectId(excludeBookingId) };
    }

    const [overlappingBooking, overlappingBlock] = await Promise.all([
      this.bookingModel.findOne(overlapQuery),
      this.blockModel.findOne({
        resourceId: new Types.ObjectId(resourceId),
        ...blocksOverlappingFilter(new Date(startDate), new Date(endDate)),
      }),
    ]);
    return !overlappingBooking && !overlappingBlock;
  }

  /**
   * Get bookings for a resource within a date range (for availability calendar)
   */
  async getResourceBookings(
    resourceId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<BookingDocument[]> {
    return this.bookingModel
      .find({
        resourceId: new Types.ObjectId(resourceId),
        status: { $in: [BookingStatus.CONFIRMED, BookingStatus.PENDING] },
        $or: [
          {
            startDate: { $lte: endDate },
            endDate: { $gte: startDate },
          },
        ],
      })
      .populate('userId', 'name')
      .sort({ startDate: 1 })
      .exec();
  }

  /**
   * Complete expired bookings (cron job)
   */
  async completeExpiredBookings(): Promise<void> {
    const now = new Date();

    const result = await this.bookingModel.updateMany(
      {
        status: { $in: [BookingStatus.CONFIRMED, BookingStatus.PENDING] },
        endDate: { $lt: now },
      },
      {
        $set: { status: BookingStatus.COMPLETED },
      },
    );

    this.logger.log(`Completed ${result.modifiedCount} expired bookings`);
  }

  /**
   * Calculate total price for a booking
   */
  private calculatePrice(
    resource: ResourceDocument,
    startDate: Date,
    endDate: Date,
  ): number {
    const start = new Date(startDate);
    const end = new Date(endDate);
    const diffMs = end.getTime() - start.getTime();
    const diffHours = diffMs / (1000 * 60 * 60);
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

    // If resource has hourly pricing and booking is less than a day
    if (resource.pricePerHour && diffHours < 24) {
      return Math.ceil(diffHours) * resource.pricePerHour;
    }

    // Otherwise use daily pricing
    return diffDays * resource.pricePerDay;
  }
}

