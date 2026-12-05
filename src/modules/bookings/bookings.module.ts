import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Booking, BookingSchema } from './schemas/booking.schema';
import { Resource, ResourceSchema } from '../resources/schemas/resource.schema';
import { ResourceBlock, ResourceBlockSchema } from '../resources/schemas/resource-block.schema';
import { TenantProfile, TenantProfileSchema } from '../tenant-profiles/schemas/tenant-profile.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { BookingsService } from './bookings.service';
import { BookingsController } from './bookings.controller';
import { NotificationModule } from '../../shared/services/notification.module';
import { EmailModule } from '../../shared/services/email.module';
import { ConceptsModule } from '../concepts/concepts.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Booking.name, schema: BookingSchema },
      { name: Resource.name, schema: ResourceSchema },
      { name: ResourceBlock.name, schema: ResourceBlockSchema },
      { name: TenantProfile.name, schema: TenantProfileSchema },
      { name: User.name, schema: UserSchema },
    ]),
    NotificationModule,
    EmailModule,
    ConceptsModule,
  ],
  controllers: [BookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
