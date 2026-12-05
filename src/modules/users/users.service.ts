import * as crypto from "crypto";
import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types, QueryFilter } from "mongoose";
import { ConfigService } from "@nestjs/config";
import {
  User,
  UserDocument,
  UserRole,
  isAdminRole,
} from "./schemas/user.schema";
import {
  UpdateUserDto,
  UserQueryDto,
  CreateAdminUserDto,
  UpdateAdminUserDto,
  UpdateRoleDto,
  UpdateCareInfoDto,
} from "./dto";
import { PaginatedResponseDto } from "../../common/dto/pagination.dto";
import {
  Organization,
  OrganizationDocument,
} from "../organizations/schemas/organization.schema";
import { EmailService } from "../../shared/services/email.service";
import {
  Building,
  BuildingDocument,
} from "../buildings/schemas/building.schema";
import { assertIdsInOrg, findInOrg } from "../../common/schemas/tenant";
import { getBlockedIds } from "./blocking";

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Organization.name)
    private readonly organizationModel: Model<OrganizationDocument>,
    @InjectModel(Building.name)
    private readonly buildingModel: Model<BuildingDocument>,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Find user by ID
   */
  async findById(id: string): Promise<UserDocument> {
    const user = await this.userModel.findById(id);

    if (!user) {
      throw new NotFoundException("User not found");
    }

    return user;
  }

  /**
   * Find user by email
   */
  async findByEmail(email: string): Promise<UserDocument | null> {
    return this.userModel.findOne({ email: email.toLowerCase() });
  }

  /**
   * Find user by ID with password included (for auth)
   */
  async findByIdWithPassword(id: string): Promise<UserDocument> {
    const user = await this.userModel.findById(id).select("+password");

    if (!user) {
      throw new NotFoundException("User not found");
    }

    return user;
  }

  /**
   * Find paginated users by organization with filters
   */
  async findByOrganization(
    organizationId: string,
    query: UserQueryDto,
  ): Promise<PaginatedResponseDto<UserDocument>> {
    const {
      page = 1,
      limit = 20,
      sortBy = "name",
      sortOrder = "asc",
      search,
      building,
      isHelpfulNeighbor,
      role,
      onlyRoles,
      excludeRoles,
    } = query;

    const skip = (page - 1) * limit;

    const adminOnlyQuery =
      query.onlyRoles &&
      query.onlyRoles
        .split(",")
        .map((r) => r.trim())
        .every((r) => r === UserRole.ADMIN || r === UserRole.SUPER_ADMIN);

    // Build filter query (exclude private profiles from neighbors list)
    const filter: QueryFilter<UserDocument> = {
      organizationId: new Types.ObjectId(organizationId),
      isProfilePrivate: { $ne: true },
      isDeleted: { $ne: true },
    };

    const andClauses: Record<string, unknown>[] = [];

    if (adminOnlyQuery) {
      // Show active admins and pending invitations, but not deactivated admins.
      andClauses.push({
        $or: [
          { isActive: true },
          { setupTokenExpires: { $exists: true, $ne: null } },
        ],
      });
    } else {
      filter.isActive = true;
    }

    // Search by name or email
    if (search) {
      andClauses.push({
        $or: [
          { name: { $regex: search, $options: "i" } },
          { email: { $regex: search, $options: "i" } },
        ],
      });
    }

    if (andClauses.length > 0) {
      filter.$and = andClauses as any;
    }

    // Filter by building membership
    if (query.buildingId) {
      filter.buildingIds = new Types.ObjectId(query.buildingId);
    }

    // Filter by building
    if (building) {
      filter.building = building;
    }

    // Filter by helpful neighbor status
    if (typeof isHelpfulNeighbor === "boolean") {
      filter.isHelpfulNeighbor = isHelpfulNeighbor;
    }

    // Filter by role
    if (role) {
      filter.role = role;
    }

    // Only include specific roles (comma-separated)
    if (onlyRoles) {
      const roles = onlyRoles.split(",").map((r) => r.trim());
      filter.role = { $in: roles } as any;
    }

    // Exclude specific roles (comma-separated)
    if (excludeRoles) {
      const roles = excludeRoles.split(",").map((r) => r.trim());
      filter.role = { ...((filter.role as any) || {}), $nin: roles } as any;
    }

    // Execute query with pagination
    const query2 = this.userModel
      .find(filter)
      .sort({ [sortBy]: sortOrder === "desc" ? -1 : 1 })
      .skip(skip)
      .limit(limit);
    if (adminOnlyQuery) {
      query2.select("+setupTokenExpires");
    }

    const [users, total] = await Promise.all([
      query2.exec(),
      this.userModel.countDocuments(filter),
    ]);

    return new PaginatedResponseDto(users, total, page, limit);
  }

  /**
   * Update user fields
   */
  async update(
    userId: string,
    updateDto: UpdateUserDto,
  ): Promise<UserDocument> {
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: updateDto },
      { new: true, runValidators: true },
    );

    if (!user) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`User updated: ${user.email}`);
    return user;
  }

  /**
   * Update user avatar URL
   */
  async updateAvatar(userId: string, avatarUrl: string): Promise<UserDocument> {
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: { avatarUrl } },
      { new: true },
    );

    if (!user) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`Avatar updated for user: ${user.email}`);
    return user;
  }

  /**
   * Get all helpful neighbors in an organization
   */
  async getHelpfulNeighbors(
    organizationId: string,
    buildingId?: string,
  ): Promise<UserDocument[]> {
    return this.userModel
      .find({
        organizationId: new Types.ObjectId(organizationId),
        isHelpfulNeighbor: true,
        isActive: true,
        isDeleted: { $ne: true },
        isProfilePrivate: { $ne: true },
        // Org-wide staff are linked to every building, so they'd show up everywhere
        role: { $nin: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
        ...(buildingId ? { buildingIds: new Types.ObjectId(buildingId) } : {}),
      })
      .sort({ name: 1 })
      .exec();
  }

  /**
   * Deactivate user (soft disable)
   */
  async deactivate(userId: string): Promise<void> {
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: { isActive: false } },
      { new: true },
    );

    if (!user) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`User deactivated: ${user.email}`);
  }

  /**
   * Reactivate user
   */
  async reactivate(userId: string): Promise<UserDocument> {
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: { isActive: true } },
      { new: true },
    );

    if (!user) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`User reactivated: ${user.email}`);
    return user;
  }

  /**
   * Hard delete user
   */
  async delete(userId: string): Promise<void> {
    const result = await this.userModel.deleteOne({ _id: userId });

    if (result.deletedCount === 0) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`User deleted: ${userId}`);
  }

  /**
   * Count users in an organization
   */
  async countByOrganization(organizationId: string): Promise<number> {
    return this.userModel.countDocuments({
      organizationId: new Types.ObjectId(organizationId),
      isActive: true,
    });
  }

  /**
   * Get users by IDs (for bulk operations)
   */
  async findByIds(ids: string[]): Promise<UserDocument[]> {
    return this.userModel.find({
      _id: { $in: ids.map((id) => new Types.ObjectId(id)) },
    });
  }

  /**
   * Check if user belongs to organization
   */
  async belongsToOrganization(
    userId: string,
    organizationId: string,
  ): Promise<boolean> {
    const user = await this.userModel.findOne({
      _id: userId,
      organizationId: new Types.ObjectId(organizationId),
    });

    return !!user;
  }

  /**
   * Invite an admin user by email. Creates a pending (inactive) user with a
   * setup token and sends them an email to complete their account setup.
   */
  async createAdminUser(
    organizationId: string,
    dto: CreateAdminUserDto,
    inviterUserId: string,
  ): Promise<UserDocument> {
    const emailLower = dto.email.toLowerCase();

    const existingUser = await this.userModel.findOne({ email: emailLower });
    if (existingUser) {
      throw new ConflictException("A user with this email already exists");
    }

    // buildingIds (and the primaryBuildingId derived from it) drive building-
    // scoped access, so every one must be a building in the caller's org.
    await assertIdsInOrg(
      this.buildingModel,
      dto.buildingIds,
      organizationId,
      "Building",
    );

    const buildingObjectIds = (dto.buildingIds || []).map(
      (id) => new Types.ObjectId(id),
    );

    // Generate setup token (plain for email, sha256 for DB)
    const plainToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto
      .createHash("sha256")
      .update(plainToken)
      .digest("hex");

    const emailLocalPart = emailLower.split("@")[0] || "Bruker";

    const user = new this.userModel({
      name: emailLocalPart,
      email: emailLower,
      role: dto.role,
      organizationId: new Types.ObjectId(organizationId),
      buildingIds: buildingObjectIds,
      primaryBuildingId:
        buildingObjectIds.length > 0 ? buildingObjectIds[0] : undefined,
      isActive: false,
      setupToken: hashedToken,
      setupTokenExpires: new Date(Date.now() + 72 * 60 * 60 * 1000),
    });

    await user.save();
    this.logger.log(
      `Admin invitation created: ${user.email} (${user.role}) by ${inviterUserId}`,
    );

    // Fire-and-forget send (do not block on SendGrid)
    this.sendAdminSetupEmailSafe(user, plainToken, inviterUserId);

    return user;
  }

  /**
   * Resend the admin setup invitation: regenerate the token, reset the
   * expiry to 72h from now, and send a fresh email. Only works for users
   * that are still pending (isActive=false AND have a setupTokenExpires).
   * Without an inviter (the user asked for it via "forgot password") the email
   * says "En administrator".
   */
  async resendAdminInvite(
    organizationId: string,
    targetUserId: string,
    inviterUserId?: string,
  ): Promise<void> {
    const user = await this.userModel
      .findOne({
        _id: targetUserId,
        organizationId: new Types.ObjectId(organizationId),
      })
      .select("+setupToken +setupTokenExpires");

    if (!user) {
      throw new NotFoundException("User not found");
    }

    if (user.isActive || !user.setupTokenExpires) {
      throw new BadRequestException(
        "This user is not pending a setup invitation",
      );
    }

    const plainToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto
      .createHash("sha256")
      .update(plainToken)
      .digest("hex");

    user.setupToken = hashedToken;
    user.setupTokenExpires = new Date(Date.now() + 72 * 60 * 60 * 1000);
    await user.save();

    this.logger.log(
      `Admin invitation resent: ${user.email} by ${inviterUserId ?? "the user (forgot password)"}`,
    );

    this.sendAdminSetupEmailSafe(user, plainToken, inviterUserId);
  }

  /**
   * Build the setup link and send the email. Never throws.
   */
  private async sendAdminSetupEmailSafe(
    user: UserDocument,
    plainToken: string,
    inviterUserId?: string,
  ): Promise<void> {
    try {
      const [organization, inviter] = await Promise.all([
        this.organizationModel.findById(user.organizationId),
        inviterUserId ? this.userModel.findById(inviterUserId) : null,
      ]);
      const frontendUrl =
        this.configService.get<string>("frontendUrl") || "";
      const setupLink = `${frontendUrl}/setup-account?token=${plainToken}`;
      const roleLabel =
        user.role === UserRole.SUPER_ADMIN ? "superadministrator" : "administrator";

      await this.emailService.sendAdminSetupEmail(
        user.email,
        organization?.name || "Grunnsteinen",
        inviter?.name || "En administrator",
        roleLabel,
        setupLink,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send admin setup email to ${user.email}`,
        error as Error,
      );
    }
  }

  /**
   * Update an admin user's details
   */
  async updateAdminUser(
    organizationId: string,
    userId: string,
    dto: UpdateAdminUserDto,
  ): Promise<UserDocument> {
    const user = await this.userModel.findOne({
      _id: userId,
      organizationId: new Types.ObjectId(organizationId),
    });

    if (!user || user.isDeleted) {
      throw new NotFoundException("User not found");
    }

    if (!isAdminRole(user.role)) {
      throw new BadRequestException("This endpoint is for admin users only");
    }

    // Check email uniqueness if being changed
    if (dto.email && dto.email.toLowerCase() !== user.email) {
      const existingUser = await this.userModel.findOne({
        email: dto.email.toLowerCase(),
        _id: { $ne: user._id },
      });
      if (existingUser) {
        throw new ConflictException("A user with this email already exists");
      }
    }

    const updateData: any = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.email !== undefined) updateData.email = dto.email.toLowerCase();
    if (dto.phone !== undefined) updateData.phone = dto.phone;
    if (dto.role !== undefined) updateData.role = dto.role;
    if (dto.buildingIds !== undefined) {
      await assertIdsInOrg(
        this.buildingModel,
        dto.buildingIds,
        organizationId,
        "Building",
      );
      updateData.buildingIds = dto.buildingIds.map(
        (id) => new Types.ObjectId(id),
      );
      if (dto.buildingIds.length > 0) {
        updateData.primaryBuildingId = new Types.ObjectId(dto.buildingIds[0]);
      }
    }

    const updated = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: updateData },
      { new: true, runValidators: true },
    );

    if (!updated) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`Admin user updated: ${updated.email}`);
    return updated;
  }

  /**
   * Admin: update a resident's pårørende / pets on their behalf.
   * Org-scoped; works on any user in the organization (unlike updateAdminUser,
   * which is restricted to admin-role users).
   */
  async updateCareInfo(
    organizationId: string,
    userId: string,
    dto: UpdateCareInfoDto,
  ): Promise<UserDocument> {
    const updateData: any = {};
    if (dto.emergencyContacts !== undefined) {
      updateData.emergencyContacts = dto.emergencyContacts;
    }
    if (dto.pets !== undefined) {
      updateData.pets = dto.pets;
    }

    const updated = await this.userModel.findOneAndUpdate(
      {
        _id: userId,
        organizationId: new Types.ObjectId(organizationId),
        isDeleted: { $ne: true },
      },
      { $set: updateData },
      { new: true, runValidators: true },
    );

    if (!updated) {
      throw new NotFoundException("User not found");
    }

    this.logger.log(`Care info updated for user: ${updated.email}`);
    return updated;
  }

  /**
   * Update any user's role
   */
  async updateRole(
    organizationId: string,
    userId: string,
    dto: UpdateRoleDto,
    callerRole: string,
  ): Promise<UserDocument> {
    const user = await this.userModel.findOne({
      _id: userId,
      organizationId: new Types.ObjectId(organizationId),
    });

    if (!user) {
      throw new NotFoundException("User not found");
    }

    // Only super_admin can set super_admin role
    if (
      dto.role === UserRole.SUPER_ADMIN &&
      callerRole !== UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException(
        "Only a super_admin can assign the super_admin role",
      );
    }

    user.role = dto.role;
    await user.save();

    this.logger.log(`User role updated: ${user.email} -> ${dto.role}`);
    return user;
  }

  /**
   * Deactivate (or hard-delete if pending) any user by admin
   */
  async deactivateUser(organizationId: string, userId: string): Promise<void> {
    const user = await this.userModel
      .findOne({
        _id: userId,
        organizationId: new Types.ObjectId(organizationId),
      })
      .select("+setupTokenExpires");

    if (!user) {
      throw new NotFoundException("User not found");
    }

    const isPending = !user.isActive && !!user.setupTokenExpires;

    if (isPending) {
      await this.userModel.deleteOne({ _id: user._id });
      this.logger.log(`Pending admin invitation cancelled: ${user.email}`);
      return;
    }

    user.isActive = false;
    await user.save();
    // A moved-out resident must stop receiving pushes on their devices.
    await this.userModel.updateOne({ _id: user._id }, { $unset: { pushTokens: "" } });
    this.logger.log(`User deactivated by admin: ${user.email}`);
  }

  /** Ids of the users `userId` has blocked. */
  async getBlockedUserIds(userId: string): Promise<string[]> {
    const ids = await getBlockedIds(this.userModel, userId);
    return ids.map((id) => id.toString());
  }

  /** Block a neighbour in the caller's organisation. Idempotent. */
  async blockUser(userId: string, targetId: string, orgId: string): Promise<void> {
    if (userId === targetId) {
      throw new BadRequestException("You cannot block yourself");
    }
    const target = await findInOrg(this.userModel, targetId, orgId, "_id isDeleted", "User");
    if (!target || target.isDeleted) {
      throw new NotFoundException("User not found");
    }
    await this.userModel.updateOne(
      { _id: new Types.ObjectId(userId), organizationId: new Types.ObjectId(orgId) },
      { $addToSet: { blockedUserIds: new Types.ObjectId(targetId) } },
    );
  }

  /** Remove a block. Idempotent; a malformed id reads as not found. */
  async unblockUser(userId: string, targetId: string, orgId: string): Promise<void> {
    if (!Types.ObjectId.isValid(targetId)) {
      throw new NotFoundException("User not found");
    }
    await this.userModel.updateOne(
      { _id: new Types.ObjectId(userId), organizationId: new Types.ObjectId(orgId) },
      { $pull: { blockedUserIds: new Types.ObjectId(targetId) } },
    );
  }

  /** Register a device token. It moves to this user if another account had it. */
  async addPushToken(userId: string, token: string): Promise<void> {
    const userOid = new Types.ObjectId(userId);
    await this.userModel.updateMany(
      { _id: { $ne: userOid }, pushTokens: token },
      { $pull: { pushTokens: token } },
    );
    await this.userModel.updateOne({ _id: userOid }, { $addToSet: { pushTokens: token } });
  }

  /** Remove a device token from this user only. Idempotent. */
  async removePushToken(userId: string, token: string): Promise<void> {
    await this.userModel.updateOne(
      { _id: new Types.ObjectId(userId) },
      { $pull: { pushTokens: token } },
    );
  }
}
