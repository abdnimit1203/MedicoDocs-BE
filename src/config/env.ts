import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export const env = {
  PORT: process.env.PORT || '5000',
  NODE_ENV: process.env.NODE_ENV || 'development',
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
  MONGO_URI: process.env.MONGO_URI || '',
  // The shared Gemini key everybody uses until they add their own.
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  // Master secret that encrypts users' own API keys at rest (32+ characters).
  // Losing or changing it makes every saved user key unreadable.
  KEY_ENCRYPTION_SECRET: process.env.KEY_ENCRYPTION_SECRET || '',
  // Requests per user per day on the shared key, so one person can't use it all up.
  SHARED_AI_DAILY_LIMIT: positiveInt(process.env.SHARED_AI_DAILY_LIMIT, 30),
  // Photos one person may upload per day.
  DAILY_UPLOAD_LIMIT: positiveInt(process.env.DAILY_UPLOAD_LIMIT, 100),
  // Who may open the admin dashboard: verified sign-in emails, separated by commas.
  ADMIN_EMAILS: (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  IMAGEKIT_URL_ENDPOINT:
    process.env.NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT || process.env.IMAGEKIT_URL_ENDPOINT || '',
};

export function validateRequiredEnv(requiredKeys: string[]) {
  const missing = requiredKeys.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}
