import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
  FileTypeValidator,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
  ApiParam,
} from '@nestjs/swagger';
import { ResourcesService } from './resources.service';
import {
  AddResourceImagesDto,
  CreateResourceDto,
  UpdateResourceDto,
  ResourceQueryDto,
  ResourceResponseDto,
  CreateResourceBlockDto,
  ResourceCalendarQueryDto,
} from './dto';
import { isBoardOrAbove } from '../users/schemas/user.schema';
import { CurrentUser, CurrentUserData } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ThrottleUpload } from '../../common/decorators/throttle-upload.decorator';
import { Type } from 'class-transformer';
import { IsDate, IsOptional } from 'class-validator';

class AvailabilityQueryDto {
  @IsOptional()
  @IsDate()
  @Type(() => Date)
  start?: Date;

  @IsOptional()
  @IsDate()
  @Type(() => Date)
  end?: Date;
}

@ApiTags('Resources')
@ApiBearerAuth('JWT-auth')
@Controller('resources')
export class ResourcesController {
  constructor(
    private readonly resourcesService: ResourcesService,
  ) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @ApiOperation({ summary: 'Create a new resource (Board/Admin only)' })
  @ApiResponse({
    status: 201,
    description: 'Resource created successfully',
    type: ResourceResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  async create(
    @CurrentUser() user: CurrentUserData,
    @Body() createResourceDto: CreateResourceDto,
  ) {
    return this.resourcesService.create(user.organizationId, createResourceDto);
  }

  @Get()
  @ApiOperation({ summary: 'Get paginated resources in organization' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of resources',
  })
  async findAll(
    @CurrentUser() user: CurrentUserData,
    @Query() query: ResourceQueryDto,
  ) {
    return this.resourcesService.findAll(user.organizationId, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get resource by ID' })
  @ApiResponse({
    status: 200,
    description: 'Resource details',
    type: ResourceResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async findOne(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
  ) {
    return this.resourcesService.findById(id, user.organizationId);
  }

  @Get(':id/availability')
  @ApiOperation({ summary: 'Get resource availability for date range' })
  @ApiResponse({
    status: 200,
    description: 'Available time slots',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start: { type: 'string', format: 'date-time' },
          end: { type: 'string', format: 'date-time' },
          available: { type: 'boolean' },
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid date range' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async getAvailability(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Query() query: AvailabilityQueryDto,
  ) {
    const { start, end } = query;

    if (!start || !end) {
      throw new BadRequestException('Start and end dates are required');
    }

    return this.resourcesService.getAvailability(id, user.organizationId, start, end);
  }

  @Get(':id/calendar')
  @ApiOperation({
    summary: 'Bookings and blocked days for a resource (calendar view)',
    description:
      'Pending and confirmed bookings both hold their dates. Residents see only start, end, status and whether a booking is theirs; board/admin also get booking id, booker name and block reason.',
  })
  @ApiResponse({ status: 200, description: '{ bookings: [...], blocks: [...] }' })
  @ApiResponse({ status: 400, description: 'Invalid date range' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async getCalendar(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Query() query: ResourceCalendarQueryDto,
  ) {
    return this.resourcesService.getCalendar(id, user.organizationId, query.start, query.end, {
      userId: user.userId,
      isBoard: isBoardOrAbove(user.role),
    });
  }

  @Post(':id/blocks')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @ApiOperation({ summary: 'Mark days as unavailable (Board/Admin only)' })
  @ApiResponse({ status: 201, description: 'Block created' })
  @ApiResponse({ status: 400, description: 'Invalid range, or a confirmed booking falls in it' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async createBlock(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Body() dto: CreateResourceBlockDto,
  ) {
    return this.resourcesService.createBlock(id, user.organizationId, user.userId, dto);
  }

  @Delete(':id/blocks/:blockId')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a block (Board/Admin only)' })
  @ApiResponse({ status: 204, description: 'Block removed' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Block not found' })
  async deleteBlock(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Param('blockId') blockId: string,
  ) {
    await this.resourcesService.deleteBlock(id, blockId, user.organizationId);
  }

  @Patch(':id')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @ApiOperation({ summary: 'Update resource (Board/Admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Resource updated',
    type: ResourceResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async update(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Body() updateResourceDto: UpdateResourceDto,
  ) {
    return this.resourcesService.update(id, user.organizationId, updateResourceDto);
  }

  @Post(':id/image')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({ summary: 'Upload image to resource (Board/Admin only)' })
  @ApiParam({ name: 'id', description: 'Resource ID' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Resource image file (jpg, png, webp)',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Image uploaded successfully',
    type: ResourceResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid file' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async uploadImage(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 5 * 1024 * 1024 }),
          new FileTypeValidator({ fileType: /(jpg|jpeg|png|webp)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
  ) {
    return this.resourcesService.uploadImage(id, user.organizationId, file);
  }

  @Post(':id/images')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @ApiOperation({ summary: 'Add images to resource (Board/Admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Images added successfully',
    type: ResourceResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async addImages(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Body() body: AddResourceImagesDto,
  ) {
    return this.resourcesService.addImages(id, user.organizationId, body.imageUrls);
  }

  @Delete(':id/images')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove image from resource (Board/Admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Image removed successfully',
    type: ResourceResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  async removeImage(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Body() body: { imageUrl: string },
  ) {
    return this.resourcesService.removeImage(id, user.organizationId, body.imageUrl);
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('board', 'admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete resource (Board/Admin only)',
    description:
      'Deletes the resource and its blocked days. Refused with 409 when it has bookings; hide it with PATCH isActive=false instead.',
  })
  @ApiResponse({ status: 204, description: 'Resource deleted' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  @ApiResponse({ status: 409, description: 'Resource has bookings' })
  async remove(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
  ): Promise<void> {
    await this.resourcesService.remove(id, user.organizationId);
  }
}
