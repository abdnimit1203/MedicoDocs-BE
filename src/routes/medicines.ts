import { Router, Request, Response } from 'express';
import { requireAuth } from '../middlewares/auth';
import { findMedicine } from '../services/medicineInfo';

const router = Router();
router.use(requireAuth);

/** POST /api/medicines/lookup { names } -> one entry per name, null when it is not in the list. */
router.post('/lookup', (req: Request, res: Response): void => {
  const names: unknown = req.body?.names;
  if (!Array.isArray(names) || names.length > 100 || !names.every((n) => typeof n === 'string' && n.length <= 200)) {
    res.status(400).json({ success: false, error: { message: 'Send up to 100 medicine names.' } });
    return;
  }
  res.json({ success: true, data: names.map(findMedicine) });
});

export default router;
