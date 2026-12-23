import { Router, Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { isAdmin, requireAuth } from '../middlewares/auth';
import { AdminAction, IAdminAction } from '../models/AdminAction';
import { User } from '../models/User';
import { aiByDay, listAccounts } from '../services/adminStats';
import { measurePhotos } from '../services/imageStore';

const router = Router();

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (isAdmin(req.user)) return next();
  res.status(403).json({ success: false, error: { message: 'This page is only for the MedicoDocs admin.' } });
}

router.use(requireAuth, requireAdmin);

const fail = (res: Response, status: number, message: string) => {
  res.status(status).json({ success: false, error: { message } });
};

const handle = (work: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    await work(req, res);
  } catch (err: any) {
    console.error(`[Admin] ${req.method} ${req.route?.path} failed:`, err?.message);
    if (!res.headersSent) fail(res, 500, 'That did not work. Please try again.');
  }
};

/** GET /api/admin/overview: every account with its usage, and AI requests per day. */
router.get('/overview', handle(async (_req, res) => {
  const [accounts, days] = await Promise.all([listAccounts(), aiByDay(14)]);
  res.json({
    success: true,
    data: { accounts, days, limits: { sharedAi: env.SHARED_AI_DAILY_LIMIT, uploads: env.DAILY_UPLOAD_LIMIT } },
  });
}));

async function sendAccount(res: Response, uid: string) {
  const [[account], days, history] = await Promise.all([
    listAccounts(uid),
    aiByDay(30, uid),
    AdminAction.find({ userId: uid }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  if (!account) return fail(res, 404, 'That account no longer exists.');
  res.json({ success: true, data: { account, days, history } });
}

router.get('/users/:uid', handle((req, res) => sendAccount(res, req.params.uid)));

/** Reads the text an admin typed. Answers the request itself when it is missing or too long. */
function readText(req: Request, res: Response, what: string): string | null {
  const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (text && text.length <= 500) return text;
  fail(res, 400, text ? `Please keep the ${what} under 500 characters.` : `Please write the ${what}. The person will see it.`);
  return null;
}

/** Changes an account and writes down who did it. Admins can't be warned or blocked. */
async function change(req: Request, res: Response, action: IAdminAction['action'], update: object, note = '') {
  const user = await User.findOne({ firebaseUid: req.params.uid });
  if (!user) return fail(res, 404, 'That account no longer exists.');
  if (env.ADMIN_EMAILS.includes((user.email || '').toLowerCase())) return fail(res, 400, 'This is an admin account, so it cannot be warned or blocked.');
  await AdminAction.create({ userId: user.firebaseUid, admin: req.user!.email, action, note });
  await User.updateOne({ _id: user._id }, update);
  await sendAccount(res, user.firebaseUid);
}

router.post('/users/:uid/warn', handle(async (req, res) => {
  const message = readText(req, res, 'warning');
  if (message) await change(req, res, 'warn', { $set: { warning: { message, sentAt: new Date(), seenAt: null } } }, message);
}));

router.delete('/users/:uid/warn', handle((req, res) => change(req, res, 'clear_warning', { $unset: { warning: 1 } })));

router.post('/users/:uid/block', handle(async (req, res) => {
  const message = readText(req, res, 'reason');
  if (message) await change(req, res, 'block', { $set: { status: 'blocked', blockReason: message } }, message);
}));

router.delete('/users/:uid/block', handle((req, res) => change(req, res, 'unblock', { $set: { status: 'active', blockReason: '' } })));

/** Asks ImageKit what one account really has stored. */
router.post('/users/:uid/photos', handle(async (req, res) => {
  const { uid } = req.params;
  if (!(await User.exists({ firebaseUid: uid }))) return fail(res, 404, 'That account no longer exists.');
  const { count, bytes } = await measurePhotos(uid);
  await User.updateOne({ firebaseUid: uid }, { photoCount: count, photoBytes: bytes, photosCountedAt: new Date() });
  await sendAccount(res, uid);
}));

export default router;
