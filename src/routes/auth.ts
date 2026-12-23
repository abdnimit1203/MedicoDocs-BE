import { Router, Request, Response } from 'express';
import { isAdmin, requireAuth } from '../middlewares/auth';
import { IUser, User } from '../models/User';

const router = Router();

/** What the app may know about the signed-in account, including a warning or block from the admin. */
const accountView = (user: IUser, req: Request) => ({
  _id: user._id,
  firebaseUid: user.firebaseUid,
  email: user.email,
  displayName: user.displayName,
  photoURL: user.photoURL,
  provider: user.provider,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
  isAdmin: isAdmin(req.user),
  blocked: user.status === 'blocked',
  blockReason: user.blockReason,
  warning: user.warning?.message && !user.warning.seenAt ? { message: user.warning.message, sentAt: user.warning.sentAt } : null,
});

/**
 * POST /api/auth/sync
 * Synchronizes verified Firebase authenticated identity with backend MongoDB User record
 */
router.post('/sync', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const firebaseUid = req.user!.uid;
    const email = req.user!.email || '';
    const { displayName, photoURL, provider } = req.body;

    // One atomic upsert: the app syncs twice right after sign-up, and a separate
    // find-then-create let the second request fail on the unique index.
    const update = Object.fromEntries(
      Object.entries({ email, displayName: displayName || '', photoURL, provider }).filter(([, value]) => typeof value === 'string' && value)
    );
    const user = await User.findOneAndUpdate(
      { firebaseUid },
      { $set: update },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    res.status(200).json({
      success: true,
      data: accountView(user, req),
    });
  } catch (error: any) {
    console.error('Error synchronizing user:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to synchronize authenticated user.' },
    });
  }
});

/**
 * GET /api/auth/me
 * Returns currently authenticated user context from MongoDB
 */
router.get('/me', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const firebaseUid = req.user!.uid;
    let user = await User.findOne({ firebaseUid });

    if (!user) {
      user = new User({
        firebaseUid,
        email: req.user!.email || '',
        displayName: req.user!.name || '',
        photoURL: '',
        provider: 'firebase',
      });
      await user.save();
    }

    res.status(200).json({
      success: true,
      data: accountView(user, req),
    });
  } catch (error: any) {
    console.error('Error fetching user profile:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch authenticated user profile.' },
    });
  }
});

export default router;
