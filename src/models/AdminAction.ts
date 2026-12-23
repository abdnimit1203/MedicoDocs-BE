import { Schema, model, Document } from 'mongoose';

/** A permanent note of who did what to which account. */
export interface IAdminAction extends Document {
  userId: string;
  admin: string;
  action: 'warn' | 'clear_warning' | 'block' | 'unblock';
  note: string;
  createdAt: Date;
}

const AdminActionSchema = new Schema<IAdminAction>(
  {
    userId: { type: String, required: true, index: true },
    admin: { type: String, required: true },
    action: { type: String, required: true, enum: ['warn', 'clear_warning', 'block', 'unblock'] },
    note: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const AdminAction = model<IAdminAction>('AdminAction', AdminActionSchema);
