import { Schema, model, Document } from 'mongoose';

/**
 * A user's own Gemini key, encrypted. Kept out of the User collection so no
 * profile query can ever return it by accident; the secret parts are also
 * `select: false` and must be asked for explicitly.
 */
export interface IUserApiKey extends Document {
  userId: string;
  ciphertext: string;
  iv: string;
  tag: string;
  last4: string;
  status: 'active' | 'rejected';
  createdAt: Date;
  updatedAt: Date;
}

const UserApiKeySchema = new Schema<IUserApiKey>(
  {
    userId: { type: String, required: true, unique: true },
    ciphertext: { type: String, required: true, select: false },
    iv: { type: String, required: true, select: false },
    tag: { type: String, required: true, select: false },
    last4: { type: String, required: true },
    status: { type: String, enum: ['active', 'rejected'], default: 'active' },
  },
  { timestamps: true }
);

export const UserApiKey = model<IUserApiKey>('UserApiKey', UserApiKeySchema);
