import { Schema, model, Document } from 'mongoose';

/** Counts each user's AI requests per day. Stores numbers only, never content. */
export interface IAiUsage extends Document {
  userId: string;
  day: string;
  shared: number;
  own: number;
  uploads: number;
  /** Set when Google said this key had no requests left for the day. */
  sharedLimitHit: boolean;
  ownLimitHit: boolean;
  createdAt: Date;
}

const AiUsageSchema = new Schema<IAiUsage>({
  userId: { type: String, required: true },
  day: { type: String, required: true },
  shared: { type: Number, default: 0 },
  own: { type: Number, default: 0 },
  uploads: { type: Number, default: 0 },
  sharedLimitHit: { type: Boolean, default: false },
  ownLimitHit: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 40 },
});

AiUsageSchema.index({ userId: 1, day: 1 }, { unique: true });

export const AiUsage = model<IAiUsage>('AiUsage', AiUsageSchema);
