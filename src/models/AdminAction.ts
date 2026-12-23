import { Schema, model, Document } from 'mongoose';

const ACTIONS = ['message', 'warning', 'take_back', 'answer', 'block', 'unblock', 'ai_limit'] as const;

/** A permanent note of who did what to which account. For an answer, `admin` is the person who answered. */
export interface IAdminAction extends Document {
  userId: string;
  admin: string;
  action: (typeof ACTIONS)[number];
  note: string;
  createdAt: Date;
}

const AdminActionSchema = new Schema<IAdminAction>(
  {
    userId: { type: String, required: true, index: true },
    admin: { type: String, required: true },
    action: { type: String, required: true, enum: ACTIONS },
    note: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const AdminAction = model<IAdminAction>('AdminAction', AdminActionSchema);
