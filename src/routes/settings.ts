import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth';
import { AiUsage } from '../models/AiUsage';
import { UserApiKey } from '../models/UserApiKey';
import { classifyGeminiError, createClient, quotaDay, quotaResetsAt } from '../services/geminiService';
import { encryptSecret, isKeyVaultReady } from '../services/keyVault';

const router = Router();
router.use(requireAuth);

/** What the browser may know about a saved key. The key itself is write-only. */
async function aiSettings(userId: string) {
  const [saved, usage] = await Promise.all([
    UserApiKey.findOne({ userId }),
    AiUsage.findOne({ userId, day: quotaDay() }),
  ]);
  return {
    canSaveKey: isKeyVaultReady(),
    ownKey: saved ? { last4: saved.last4, status: saved.status, savedAt: saved.updatedAt } : null,
    usage: {
      shared: usage?.shared ?? 0,
      sharedLimit: env.SHARED_AI_DAILY_LIMIT,
      own: usage?.own ?? 0,
      sharedLimitHit: usage?.sharedLimitHit ?? false,
      ownLimitHit: usage?.ownLimitHit ?? false,
      resetsAt: quotaResetsAt(),
    },
  };
}

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ success: false, error: { message } });
}

router.get('/ai', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ success: true, data: await aiSettings(req.user!.uid) });
  } catch (err: any) {
    console.error('Error reading AI settings:', err?.message);
    fail(res, 500, 'Could not load your AI settings.');
  }
});

// Each save checks the key with Google, so keep this from being used to test stolen keys in bulk.
const saveKeyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => req.user!.uid,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { message: 'Too many attempts. Please wait 15 minutes and try again.' } },
});

router.put('/ai-key', saveKeyLimiter, async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.uid;
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';

  if (!isKeyVaultReady()) return fail(res, 503, 'Saving personal keys is not switched on for this server yet.');
  if (!/^[A-Za-z0-9._-]{20,300}$/.test(apiKey)) {
    return fail(res, 400, 'That does not look like a Google AI Studio key. Copy the whole key and paste it again.');
  }

  try {
    // Listing models is free and proves the key works without using any quota.
    await createClient(apiKey).models.list({ config: { pageSize: 1 } });
  } catch (err: any) {
    const kind = classifyGeminiError(err);
    if (kind === 'bad_key') {
      return fail(res, 400, 'Google did not accept this key. If you just created it, wait a minute and try again.');
    }
    if (kind !== 'quota') return fail(res, 502, 'Could not reach Google to check the key. Please try again.');
    // Over quota still means the key is real.
  }

  try {
    await UserApiKey.findOneAndUpdate(
      { userId },
      { ...encryptSecret(apiKey, userId), last4: apiKey.slice(-4), status: 'active' },
      { upsert: true, setDefaultsOnInsert: true }
    );
    await AiUsage.updateOne({ userId, day: quotaDay() }, { own: 0, ownLimitHit: false });
    res.json({ success: true, data: await aiSettings(userId) });
  } catch (err: any) {
    console.error('Error saving user API key:', err?.message);
    fail(res, 500, 'Could not save your key. Please try again.');
  }
});

router.delete('/ai-key', async (req: Request, res: Response): Promise<void> => {
  try {
    await UserApiKey.deleteOne({ userId: req.user!.uid });
    res.json({ success: true, data: await aiSettings(req.user!.uid) });
  } catch (err: any) {
    console.error('Error deleting user API key:', err?.message);
    fail(res, 500, 'Could not remove your key. Please try again.');
  }
});

export default router;
