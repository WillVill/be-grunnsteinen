import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Resource, ResourceSchema } from './schemas/resource.schema';
import { ResourceBlock, ResourceBlockSchema } from './schemas/resource-block.schema';
import { Booking, BookingSchema } from '../bookings/schemas/booking.schema';
import { ResourcesService } from './resources.service';
import { ResourcesController } from './resources.controller';
import { S3Module } from '../../shared/services/s3.module';
import { ConceptsModule } from '../concepts/concepts.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Resource.name, schema: ResourceSchema },
      { name: ResourceBlock.name, schema: ResourceBlockSchema },
      { name: Booking.name, schema: BookingSchema },
    ]),
    S3Module,
    ConceptsModule,
  ],
  controllers: [ResourcesController],
  providers: [ResourcesService],
  exports: [ResourcesService],
})
export class ResourcesModule {}

