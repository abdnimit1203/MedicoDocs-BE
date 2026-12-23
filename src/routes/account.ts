import { Router, Request, Response } from 'express';
import { requireAuth } from '../middlewares/auth';
import { AdminAction } from '../models/AdminAction';
import { User } from '../models/User';
import { recountPhotos } from '../services/imageStore';

const router = Router();
router.use(requireAuth);

const fail = (res: Response, status: number, message: string) => {
  res.status(status).json({ success: false, error: { message } });
};

/** POST /api/account/notice/answer: the person answers the admin's message with yes or no, which closes it. */
router.post('/notice/answer', async (req: Request, res: Response): Promise<void> => {
  const { answer, sentAt } = req.body ?? {};
  const reply = typeof req.body?.reply === 'string' ? req.body.reply.trim().slice(0, 300) : '';
  const sent = new Date(sentAt);
  if ((answer !== 'yes' && answer !== 'no') || Number.isNaN(sent.getTime())) return fail(res, 400, 'Please answer yes or no.');
  try {
    // Matching on the time sent keeps a late answer from closing a newer message.
    const user = await User.findOneAndUpdate(
      { firebaseUid: req.user!.uid, 'notice.sentAt': sent, 'notice.answer': null },
      { $set: { 'notice.answer': answer, 'notice.reply': reply, 'notice.answeredAt': new Date() } }
    );
    if (user) {
      const note = `${answer === 'yes' ? 'Yes' : 'No'}${reply ? `: ${reply}` : ''}`;
      await AdminAction.create({ userId: user.firebaseUid, admin: user.email, action: 'answer', note });
    }
    res.json({ success: true });
  } catch (err: any) {
    console.error('Error saving an answer:', err?.message);
    fail(res, 500, 'Something went wrong. Please try again.');
  }
});

/** GET /api/account/storage: how much space this person's photos take. */
router.get('/storage', async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findOne({ firebaseUid: req.user!.uid }).select('photoCount photoBytes photosCountedAt').lean();
    const data = user?.photosCountedAt ? { count: user.photoCount, bytes: user.photoBytes } : await recountPhotos(req.user!.uid);
    res.json({ success: true, data });
  } catch (err: any) {
    console.error('Error reading storage:', err?.message);
    fail(res, 500, 'Could not check your photo space. Please try again.');
  }
});

export default router;
