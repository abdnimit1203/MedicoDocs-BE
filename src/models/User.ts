import { Schema, model, Document } from 'mongoose';

export interface IUser extends Document {
  firebaseUid: string;
  email: string;
  displayName: string;
  photoURL: string;
  provider: string;
  /** Blocked people can still read, download and delete their own records, but nothing else. */
  status: 'active' | 'blocked';
  blockReason: string;
  /** The admin's latest message. It stays on top of the app until the person answers. */
  notice?: { kind?: 'message' | 'warning'; message?: string; sentAt?: Date; answer?: 'yes' | 'no' | null; reply?: string; answeredAt?: Date };
  /** Shared AI requests per day for this person. Null means the normal limit; 0 means own key only. */
  aiLimit?: number | null;
  lastActiveAt?: Date;
  photoCount: number;
  photoBytes: number;
  photosCountedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    firebaseUid: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    displayName: {
      type: String,
      trim: true,
      default: '',
    },
    photoURL: {
      type: String,
      trim: true,
      default: '',
    },
    provider: {
      type: String,
      trim: true,
      default: 'password',
    },
    status: { type: String, enum: ['active', 'blocked'], default: 'active' },
    blockReason: { type: String, default: '' },
    notice: {
      kind: { type: String, enum: ['message', 'warning'] },
      message: { type: String },
      sentAt: { type: Date },
      answer: { type: String, enum: ['yes', 'no', null] },
      reply: { type: String },
      answeredAt: { type: Date },
    },
    aiLimit: { type: Number, default: null, min: 0 },
    lastActiveAt: { type: Date },
    photoCount: { type: Number, default: 0 },
    photoBytes: { type: Number, default: 0 },
    photosCountedAt: { type: Date },
  },
  {
    timestamps: true,
  }
);

export const User = model<IUser>('User', UserSchema);
