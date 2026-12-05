import { IsMongoId, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { CreateBookingDto } from './create-booking.dto';

/** A booking the house host makes for a tenant: give exactly one of userId and tenantProfileId. */
export class CreateHostBookingDto extends CreateBookingDto {
  @ApiPropertyOptional({ description: 'Registered tenant to book for' })
  @IsOptional()
  @IsMongoId({ message: 'Invalid user ID format' })
  userId?: string;

  @ApiPropertyOptional({ description: 'Tenant profile to book for (registered or not)' })
  @IsOptional()
  @IsMongoId({ message: 'Invalid tenant profile ID format' })
  tenantProfileId?: string;
}
