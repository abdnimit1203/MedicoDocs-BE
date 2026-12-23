import { env } from '../config/env';
import { AiUsage } from '../models/AiUsage';
import { MedicalRecord } from '../models/MedicalRecord';
import { IUser, User } from '../models/User';
import { quotaDay } from './geminiService';

const DAY_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

/** The last `count` quota days, oldest first. */
export function recentDays(count: number, now = new Date()): string[] {
  const today = new Date(`${quotaDay(now)}T12:00:00Z`).getTime();
  return Array.from({ length: count }, (_, i) => new Date(today - (count - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

export interface IAccountNumbers {
  records: number;
  recordsToday: number;
  photos: number;
  photoBytes: number;
  uploadsToday: number;
  aiToday: number;
  /** Days in the last week on which the shared allowance was used up. */
  daysAtLimit: number;
}

/** Plain reasons an account is worth a look. A sign, not proof: a person must decide. */
export function warningSigns(n: IAccountNumbers, sharedLimit = env.SHARED_AI_DAILY_LIMIT): string[] {
  const signs: string[] = [];
  if (n.daysAtLimit >= 3) signs.push(`Used all shared AI requests on ${n.daysAtLimit} of the last 7 days`);
  if (n.aiToday >= sharedLimit * 5) signs.push(`${n.aiToday} AI requests today`);
  if (n.recordsToday >= 50) signs.push(`${n.recordsToday} records added in 24 hours`);
  if (n.uploadsToday >= 50) signs.push(`${n.uploadsToday} photos uploaded today`);
  if (n.photos >= 30 && n.photos > n.records * 5) signs.push(`${n.photos} photos but only ${n.records} records`);
  if (n.photoBytes >= 200 * MB) signs.push(`Photos take ${Math.round(n.photoBytes / MB)} MB`);
  return signs;
}

/**
 * Every account with its counts and sizes. Medical content is never selected:
 * the admin sees how much someone uses, not what is in their records.
 */
export async function listAccounts(only?: string) {
  const week = recentDays(7);
  const today = week[6];
  const [users, recordRows, usageRows] = await Promise.all([
    User.find(only ? { firebaseUid: only } : {}).lean<IUser[]>(),
    MedicalRecord.aggregate([
      ...(only ? [{ $match: { userId: only } }] : []),
      {
        $group: {
          _id: '$userId',
          records: { $sum: 1 },
          bytes: { $sum: { $bsonSize: '$$ROOT' } },
          today: { $sum: { $cond: [{ $gte: ['$createdAt', new Date(Date.now() - DAY_MS)] }, 1, 0] } },
          lastAt: { $max: '$updatedAt' },
        },
      },
    ]),
    AiUsage.find({ day: { $in: week }, ...(only && { userId: only }) }).lean(),
  ]);

  const recordsOf = new Map(recordRows.map((r) => [r._id, r]));
  const usageOf = new Map<string, typeof usageRows>();
  for (const row of usageRows) usageOf.set(row.userId, [...(usageOf.get(row.userId) ?? []), row]);

  return users.map((u) => {
    const records = recordsOf.get(u.firebaseUid);
    const usage = usageOf.get(u.firebaseUid) ?? [];
    const limit = u.aiLimit ?? env.SHARED_AI_DAILY_LIMIT;
    const now = usage.find((r) => r.day === today);
    const numbers = {
      records: records?.records ?? 0,
      recordsToday: records?.today ?? 0,
      photos: u.photoCount ?? 0,
      photoBytes: u.photoBytes ?? 0,
      uploadsToday: now?.uploads ?? 0,
      aiToday: (now?.shared ?? 0) + (now?.own ?? 0),
      daysAtLimit: limit ? usage.filter((r) => r.shared >= limit).length : 0,
    };
    const lastSeen = [u.lastActiveAt, records?.lastAt].filter(Boolean).map((d) => new Date(d).getTime());
    return {
      uid: u.firebaseUid,
      email: u.email,
      name: u.displayName,
      provider: u.provider,
      joinedAt: u.createdAt,
      lastActiveAt: lastSeen.length ? new Date(Math.max(...lastSeen)) : null,
      blocked: u.status === 'blocked',
      blockReason: u.blockReason ?? '',
      notice: u.notice?.message ? u.notice : null,
      aiLimit: u.aiLimit ?? null,
      ...numbers,
      recordBytes: records?.bytes ?? 0,
      photosCountedAt: u.photosCountedAt ?? null,
      sharedToday: now?.shared ?? 0,
      ownToday: now?.own ?? 0,
      aiWeek: usage.reduce((sum, r) => sum + r.shared + r.own, 0),
      signs: warningSigns(numbers),
    };
  });
}

/** AI requests per day, for everybody or for one account. */
export async function aiByDay(days: number, userId?: string) {
  const wanted = recentDays(days);
  const rows = await AiUsage.aggregate([
    { $match: { day: { $in: wanted }, ...(userId && { userId }) } },
    { $group: { _id: '$day', shared: { $sum: '$shared' }, own: { $sum: '$own' } } },
  ]);
  const byDay = new Map(rows.map((r) => [r._id, r]));
  return wanted.map((day) => ({ day, shared: byDay.get(day)?.shared ?? 0, own: byDay.get(day)?.own ?? 0 }));
}
