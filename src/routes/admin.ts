import { Router, Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { isAdmin, requireAuth } from '../middlewares/auth';
import { AdminAction, IAdminAction } from '../models/AdminAction';
import { User } from '../models/User';
import { aiByDay, listAccounts } from '../services/adminStats';
import { isAdminPath } from '../services/adminDoor';
import { recountPhotos } from '../services/imageStore';

const router = Router();

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (isAdmin(req.user)) return next();
  res.status(403).json({ success: false, error: { message: 'This page is only for the MedicoDocs admin.' } });
}

/** GET /api/admin/door/:path: tells the website whether an address is the admin page. */
router.get('/door/:path', (req: Request, res: Response) => {
  res.status(isAdminPath(req.params.path) ? 204 : 404).end();
});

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

/** Changes an account and writes down who did it. Admins can't be blocked or limited. */
async function change(req: Request, res: Response, action: IAdminAction['action'], update: object, note = '') {
  const user = await User.findOne({ firebaseUid: req.params.uid });
  if (!user) return fail(res, 404, 'That account no longer exists.');
  if (env.ADMIN_EMAILS.includes((user.email || '').toLowerCase())) return fail(res, 400, 'This is an admin account, so it cannot be changed here.');
  await AdminAction.create({ userId: user.firebaseUid, admin: req.user!.email, action, note });
  await User.updateOne({ _id: user._id }, update);
  await sendAccount(res, user.firebaseUid);
}

/** A message or warning. It stays on top of the person's app until they answer yes or no. */
router.post('/users/:uid/notice', handle(async (req, res) => {
  const kind = req.body?.kind === 'warning' ? 'warning' : 'message';
  const message = readText(req, res, kind);
  if (message) await change(req, res, kind, { $set: { notice: { kind, message, sentAt: new Date(), answer: null } } }, message);
}));

router.delete('/users/:uid/notice', handle((req, res) => change(req, res, 'take_back', { $unset: { notice: 1 } })));

/** Shared AI requests per day for one person. null puts back the normal limit; 0 leaves only their own key. */
router.put('/users/:uid/ai-limit', handle(async (req, res) => {
  const limit = req.body?.limit ?? null;
  if (limit !== null && !(Number.isInteger(limit) && limit >= 0 && limit <= 1000)) return fail(res, 400, 'Please give a whole number from 0 to 1000.');
  await change(req, res, 'ai_limit', { $set: { aiLimit: limit } }, limit === null ? 'Normal limit' : `${limit} a day`);
}));

router.post('/users/:uid/block', handle(async (req, res) => {
  const message = readText(req, res, 'reason');
  if (message) await change(req, res, 'block', { $set: { status: 'blocked', blockReason: message } }, message);
}));

router.delete('/users/:uid/block', handle((req, res) => change(req, res, 'unblock', { $set: { status: 'active', blockReason: '' } })));

/** Asks ImageKit what one account really has stored. */
router.post('/users/:uid/photos', handle(async (req, res) => {
  const { uid } = req.params;
  if (!(await User.exists({ firebaseUid: uid }))) return fail(res, 404, 'That account no longer exists.');
  await recountPhotos(uid);
  await sendAccount(res, uid);
}));

export default router;
