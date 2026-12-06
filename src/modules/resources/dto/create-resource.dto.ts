import {
  IsString,
  IsOptional,
  IsEnum,
  IsNumber,
  IsBoolean,
  IsMongoId,
  Matches,
  Min,
  IsInt,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ResourceType } from '../schemas/resource.schema';

const HH_MM = /^([0-1][0-9]|2[0-3]):[0-5][0-9]$/;

export class CreateResourceDto {
  @ApiPropertyOptional({
    example: '507f1f77bcf86cd799439011',
    description:
      'Building ID the resource belongs to. Required unless isConceptWide is true and conceptId is provided.',
  })
  @IsOptional()
  @IsMongoId({ message: 'Invalid building ID format' })
  buildingId?: string;

  @ApiPropertyOptional({
    example: '507f1f77bcf86cd799439011',
    description: 'Concept ID the resource belongs to. Derived from buildingId when omitted.',
  })
  @IsOptional()
  @IsMongoId({ message: 'Invalid concept ID format' })
  conceptId?: string;

  @ApiPropertyOptional({
    example: false,
    description:
      'When true, the resource is bookable by residents of every building in the concept.',
  })
  @IsOptional()
  @IsBoolean()
  isConceptWide?: boolean;
  @ApiProperty({ example: 'Selskapslokale 1' })
  @IsString()
  name: string;

  @ApiProperty({
    example: ResourceType.SELSKAPSLOKALE,
    enum: ResourceType,
    description: 'Resource type',
  })
  @IsEnum(ResourceType, {
    message: 'Type must be one of: selskapslokale, samlingen, gjestevaerelser, utstyr',
  })
  type: ResourceType;

  @ApiPropertyOptional({
    example: 'A cozy one-bedroom apartment perfect for visiting guests',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({
    example: 500,
    description: 'Price per day in the specified currency',
    minimum: 0,
  })
  @IsNumber()
  @Min(0, { message: 'Price per day must be 0 or greater' })
  @Type(() => Number)
  pricePerDay: number;

  @ApiPropertyOptional({
    example: 50,
    description: 'Price per hour (for hourly bookings)',
    minimum: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0, { message: 'Price per hour must be 0 or greater' })
  @Type(() => Number)
  pricePerHour?: number;

  @ApiPropertyOptional({
    example: 'No smoking. Maximum 2 guests. Check-in after 2 PM.',
  })
  @IsOptional()
  @IsString()
  rules?: string;

  @ApiPropertyOptional({
    example: 2,
    description: 'Minimum booking duration in hours',
    minimum: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0, { message: 'Min booking hours must be 0 or greater' })
  @Type(() => Number)
  minBookingHours?: number;

  @ApiPropertyOptional({
    example: 7,
    description: 'Maximum booking duration in days',
    minimum: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0, { message: 'Max booking days must be 0 or greater' })
  @Type(() => Number)
  maxBookingDays?: number;

  @ApiPropertyOptional({
    example: false,
    description: 'Whether bookings require approval',
  })
  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;

  @ApiPropertyOptional({
    example: 48,
    description:
      'Residents cannot cancel a confirmed booking later than this many hours before it starts; board/admin still can. 0 = no deadline.',
  })
  @IsOptional()
  @IsInt({ message: 'Fristen for avbestilling må være et helt antall timer' })
  @Min(0)
  @Max(720, { message: 'Fristen for avbestilling kan være høyst 720 timer' })
  @Type(() => Number)
  cancellationDeadlineHours?: number;

  @ApiPropertyOptional({
    example: '08:00',
    description: 'Available time start (HH:MM format)',
  })
  @IsOptional()
  @Matches(HH_MM, { message: 'Starttid må være på formatet TT:MM' })
  availableTimeStart?: string;

  @ApiPropertyOptional({
    example: '22:00',
    description: 'Available time end (HH:MM format)',
  })
  @IsOptional()
  @Matches(HH_MM, { message: 'Sluttid må være på formatet TT:MM' })
  availableTimeEnd?: string;

  @ApiPropertyOptional({
    example: 'gallery/selskapslokale.jpg',
    description:
      'Reference to a curated gallery image (CloudFront read path). The backend resolves this to a full CloudFront URL and appends it to imageUrls. Mutually exclusive with uploading a file to POST /resources/:id/image.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^gallery\/[a-z0-9-]+\.(jpg|jpeg|png|webp)$/i, {
    message: 'galleryKey must look like "gallery/<name>.<ext>"',
  })
  galleryKey?: string;
}

