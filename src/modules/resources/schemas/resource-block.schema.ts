import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";
import { baseSchemaOptions } from "../../../common/schemas/base.schema";

export type ResourceBlockDocument = ResourceBlock & Document;

/**
 * Days the house host has marked a resource as unavailable (maintenance, own use, …).
 * Whole Oslo calendar days, stored as YYYY-MM-DD so they never shift with time zones.
 */
@Schema(baseSchemaOptions)
export class ResourceBlock {
  @Prop({ type: Types.ObjectId, ref: "Organization", required: true, index: true })
  organizationId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Resource", required: true })
  resourceId: Types.ObjectId;

  /** First blocked day, YYYY-MM-DD (Oslo). */
  @Prop({ required: true, match: /^\d{4}-\d{2}-\d{2}$/ })
  startDay: string;

  /** Last blocked day, YYYY-MM-DD (Oslo), inclusive. */
  @Prop({ required: true, match: /^\d{4}-\d{2}-\d{2}$/ })
  endDay: string;

  /** Internal note for admins; never shown to residents. */
  @Prop({ trim: true, maxlength: 200 })
  reason?: string;

  @Prop({ type: Types.ObjectId, ref: "User", required: true })
  createdBy: Types.ObjectId;
}

export const ResourceBlockSchema = SchemaFactory.createForClass(ResourceBlock);

ResourceBlockSchema.index({ resourceId: 1, startDay: 1, endDay: 1 });
