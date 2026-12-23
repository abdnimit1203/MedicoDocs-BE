import { Router, Request, Response } from 'express';
import { requireAuth } from '../middlewares/auth';
import { User } from '../models/User';

const router = Router();

/** POST /api/account/warning/seen: the person has read the admin's warning. */
router.post('/warning/seen', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    await User.updateOne({ firebaseUid: req.user!.uid, 'warning.message': { $exists: true } }, { 'warning.seenAt': new Date() });
    res.json({ success: true });
  } catch (err: any) {
    console.error('Error marking warning as seen:', err?.message);
    res.status(500).json({ success: false, error: { message: 'Something went wrong. Please try again.' } });
  }
});

export default router;
