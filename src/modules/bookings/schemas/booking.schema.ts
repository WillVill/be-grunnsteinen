import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { baseSchemaOptions } from '../../../common/schemas/base.schema';

export type BookingDocument = Booking & Document;

export enum BookingStatus {
  PENDING = 'pending',
  CONFIRMED = 'confirmed',
  CANCELLED = 'cancelled',
  COMPLETED = 'completed',
}

@Schema(baseSchemaOptions)
export class Booking {
  @Prop({
    type: Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true,
  })
  organizationId: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'Resource',
    required: true,
    index: true,
  })
  resourceId: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'Building',
    index: true,
  })
  buildingId?: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'Concept',
    index: true,
  })
  conceptId?: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  })
  userId: Types.ObjectId;

  @Prop({ required: true, index: true })
  startDate: Date;

  @Prop({ required: true, index: true })
  endDate: Date;

  @Prop({
    type: String,
    enum: Object.values(BookingStatus),
    default: BookingStatus.PENDING,
    index: true,
  })
  status: BookingStatus;

  @Prop({ required: true, min: 0 })
  totalPrice: number;

  @Prop({ default: 'NOK', trim: true })
  currency: string;

  @Prop({ trim: true })
  notes?: string;

  @Prop({ trim: true })
  adminNotes?: string;

  @Prop()
  cancelledAt?: Date;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
  })
  cancelledBy?: Types.ObjectId;

  @Prop({ trim: true })
  cancellationReason?: string;

  /** The house host who made the booking on a tenant's behalf (absent when the tenant booked). */
  @Prop({ type: Types.ObjectId, ref: 'User' })
  createdBy?: Types.ObjectId;

  /** The tenant profile the host booked for, when the tenant is not registered in the app. */
  @Prop({ type: Types.ObjectId, ref: 'TenantProfile' })
  tenantProfileId?: Types.ObjectId;

  /**
   * Name of the unregistered tenant the host booked for. Such a booking is stored on the
   * host's account (`userId`), since the tenant has none.
   */
  @Prop({ trim: true })
  bookedForName?: string;
}

export const BookingSchema = SchemaFactory.createForClass(Booking);

// Compound index for availability checking
BookingSchema.index({ resourceId: 1, startDate: 1, endDate: 1, status: 1 });
BookingSchema.index({ organizationId: 1, buildingId: 1, startDate: 1 });
BookingSchema.index({ organizationId: 1, conceptId: 1, startDate: 1 });

