import { Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env';
import { AiUsage } from '../models/AiUsage';
import { User } from '../models/User';
import { UserApiKey } from '../models/UserApiKey';
import { decryptSecret, isKeyVaultReady } from './keyVault';

/**
 * The one place that decides WHICH key and WHICH model a request uses.
 *
 *   1. The user's own key, if they saved one.
 *   2. The shared server key, within a per-user daily allowance.
 *
 * Google counts free quota per model, so when a model is out of quota or
 * overloaded the next one in the list is tried before giving up on a key.
 */
// Handwriting needs the strongest reader first.
export const SCAN_MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'];
// Chat only looks things up in typed records, so the quickest model goes first.
export const CHAT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'];

/** The model the person picked goes first; the others stay as backups. */
export const chatModels = (picked: unknown): string[] =>
  CHAT_MODELS.includes(picked as string) ? [picked as string, ...CHAT_MODELS.filter((m) => m !== picked)] : CHAT_MODELS;

const REQUEST_TIMEOUT_MS = 45_000;

// A model that was overloaded a moment ago usually still is, so it goes to the back of the line.
const BUSY_MEMORY_MS = 60_000;
const busyUntil = new Map<string, number>();
export const quietFirst = (models: string[], now = Date.now()) => {
  const busy = (m: string) => (busyUntil.get(m) ?? 0) > now;
  return [...models.filter((m) => !busy(m)), ...models.filter(busy)];
};
export const markBusy = (model: string, now = Date.now()) => busyUntil.set(model, now + BUSY_MEMORY_MS);

export type KeySource = 'own' | 'shared';
export type AiErrorCode =
  | 'SHARED_LIMIT'
  | 'DAILY_ALLOWANCE'
  | 'OWN_KEY_LIMIT'
  | 'OWN_KEY_REJECTED'
  | 'AI_BUSY'
  | 'AI_NOT_CONFIGURED'
  | 'AI_FAILED';

export class AiError extends Error {
  constructor(
    public code: AiErrorCode,
    message: string,
    public statusCode: number
  ) {
    super(message);
  }
}

type FailureKind = 'bad_key' | 'quota' | 'busy' | 'other';

export function classifyGeminiError(err: any): FailureKind {
  const status = Number(err?.status);
  const message = String(err?.message || '');
  if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid|API key expired/i.test(message)) {
    return 'bad_key';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/.test(message)) return 'quota';
  // 404 = this model isn't offered to this key; treat it like "try the next model".
  if (status === 404 || status >= 500 || /abort|timeout|timed out|fetch failed/i.test(message)) return 'busy';
  return 'other';
}

/** Google resets free daily quota at midnight Pacific, so usage is counted on that day too. */
export function quotaDay(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
}

/** The next midnight Pacific, when Google gives free keys a new day of requests. */
export function quotaResetsAt(now = new Date()): Date {
  const today = quotaDay(now);
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  do next.setUTCHours(next.getUTCHours() + 1);
  while (quotaDay(next) === today);
  return next;
}

/** Google does not report what is left on a key; the only sign is this error, once the day's quota is gone. */
export const isDailyQuotaError = (err: any) => /PerDay/i.test(String(err?.message || ''));

export function createClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey, httpOptions: { timeout: REQUEST_TIMEOUT_MS } });
}

async function countUse(userId: string, source: KeySource, amount: 1 | -1): Promise<number> {
  const usage = await AiUsage.findOneAndUpdate(
    { userId, day: quotaDay() },
    { $inc: { [source]: amount } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  return usage[source];
}

/** Shared requests per day for this person: the normal limit, unless an admin set another. */
export async function sharedLimitFor(userId: string): Promise<number> {
  const user = await User.findOne({ firebaseUid: userId }).select('aiLimit').lean();
  return user?.aiLimit ?? env.SHARED_AI_DAILY_LIMIT;
}

async function loadOwnKey(userId: string): Promise<string | null> {
  if (!isKeyVaultReady()) return null;
  const saved = await UserApiKey.findOne({ userId }).select('+ciphertext +iv +tag');
  if (!saved) return null;
  try {
    return decryptSecret(saved, userId);
  } catch {
    // Master secret was changed: the saved key is unreadable, so ask for it again.
    console.error('[AI] A saved user key could not be decrypted.');
    await UserApiKey.updateOne({ userId }, { status: 'rejected' });
    throw ownKeyRejected();
  }
}

const ownKeyRejected = () =>
  new AiError(
    'OWN_KEY_REJECTED',
    'Google did not accept your API key. Replace it or remove it in Settings.',
    400
  );

export interface IGeminiRun<T> {
  result: T;
  keySource: KeySource;
  model: string;
}

export async function runGemini<T>(
  userId: string,
  models: string[],
  call: (ai: GoogleGenAI, model: string) => Promise<T>,
  abortSignal?: AbortSignal
): Promise<IGeminiRun<T>> {
  /** Resolves to a run, or to the reason every model on this key was unavailable. */
  const tryKey = async (apiKey: string, keySource: KeySource): Promise<IGeminiRun<T> | 'quota' | 'busy'> => {
    const ai = createClient(apiKey);
    let reason: 'quota' | 'busy' = 'busy';
    let spentForToday = 0;
    for (const model of quietFirst(models)) {
      try {
        return { result: await call(ai, model), keySource, model };
      } catch (err: any) {
        // The user pressed stop: don't spend another model's quota on it.
        if (abortSignal?.aborted) throw err;
        const kind = classifyGeminiError(err);
        console.error(`[AI] ${model} failed on ${keySource} key: ${kind} (status ${err?.status ?? 'none'})`);
        if (kind === 'bad_key') {
          if (keySource === 'own') {
            await UserApiKey.updateOne({ userId }, { status: 'rejected' });
            throw ownKeyRejected();
          }
          throw new AiError('AI_NOT_CONFIGURED', 'The shared AI key is not working right now. You can add your own key in Settings.', 503);
        }
        if (kind === 'other') {
          throw new AiError('AI_FAILED', 'The AI could not process this request. Please try again.', 502);
        }
        if (kind === 'busy') markBusy(model);
        if (kind === 'quota') reason = 'quota';
        if (isDailyQuotaError(err)) spentForToday++;
      }
    }
    if (spentForToday === models.length) {
      await AiUsage.updateOne({ userId, day: quotaDay() }, { [`${keySource}LimitHit`]: true }, { upsert: true, setDefaultsOnInsert: true });
    }
    return reason;
  };

  const ownKey = await loadOwnKey(userId);
  if (ownKey) {
    const run = await tryKey(ownKey, 'own');
    if (typeof run === 'object') {
      await countUse(userId, 'own', 1);
      return run;
    }
  }

  if (!env.GEMINI_API_KEY) {
    if (ownKey) throw new AiError('OWN_KEY_LIMIT', 'Your API key has reached its limit for now. Try again later.', 429);
    throw new AiError('AI_NOT_CONFIGURED', 'No AI key is set up on the server. You can add your own key in Settings.', 503);
  }

  // Reserve first, refund on failure: two parallel requests can't both slip past the allowance.
  const limit = await sharedLimitFor(userId);
  const used = await countUse(userId, 'shared', 1);
  let succeeded = false;
  try {
    if (used > limit) {
      throw ownKey
        ? new AiError('OWN_KEY_LIMIT', 'Your API key and your shared allowance are both used up for now. Try again later.', 429)
        : new AiError(
            'DAILY_ALLOWANCE',
            limit === 0
              ? 'The shared AI key is switched off for your account. Add your own free Google key to use the AI.'
              : `You have used today's ${limit} shared AI requests. Add your own free Google key to keep going.`,
            429
          );
    }
    const run = await tryKey(env.GEMINI_API_KEY, 'shared');
    if (typeof run === 'object') {
      succeeded = true;
      return run;
    }
    if (run === 'quota') {
      throw ownKey
        ? new AiError('OWN_KEY_LIMIT', 'Your API key and the shared key have both reached their limit. Try again later.', 429)
        : new AiError('SHARED_LIMIT', 'The shared AI key has reached its limit. Add your own free Google key to keep going.', 429);
    }
    throw new AiError('AI_BUSY', "Google's AI is overloaded right now. Please try again in a minute.", 503);
  } finally {
    if (!succeeded) await countUse(userId, 'shared', -1);
  }
}

export function sendAiError(res: Response, err: any): void {
  const known = err instanceof AiError;
  if (!known) console.error('[AI] Unexpected error:', err?.message || err);
  res.status(known ? err.statusCode : 500).json({
    success: false,
    error: {
      code: known ? err.code : 'AI_FAILED',
      message: known ? err.message : 'Something went wrong while talking to the AI. Please try again.',
    },
  });
}
