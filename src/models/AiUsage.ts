import { Schema, model, Document } from 'mongoose';

/** Counts each user's AI requests per day. Stores numbers only, never content. */
export interface IAiUsage extends Document {
  userId: string;
  day: string;
  shared: number;
  own: number;
  createdAt: Date;
}

const AiUsageSchema = new Schema<IAiUsage>({
  userId: { type: String, required: true },
  day: { type: String, required: true },
  shared: { type: Number, default: 0 },
  own: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 40 },
});

AiUsageSchema.index({ userId: 1, day: 1 }, { unique: true });

export const AiUsage = model<IAiUsage>('AiUsage', AiUsageSchema);
