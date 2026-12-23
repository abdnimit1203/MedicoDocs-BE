import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { getAuth } from '../config/firebaseAdmin';
import { User } from '../models/User';

/** The email must be verified, or anyone could sign up with an admin's address. */
export const isAdmin = (user: Request['user']): boolean =>
  !!user?.emailVerified && env.ADMIN_EMAILS.includes(user.email.toLowerCase());

const ACTIVE_NOTE_MS = 10 * 60 * 1000;

/** Lets the request through unless the account is blocked. Blocked people keep access to what they already saved. */
async function admit(req: Request, res: Response, next: NextFunction): Promise<void> {
  const firebaseUid = req.user!.uid;
  try {
    const account = await User.findOne({ firebaseUid }).select('status blockReason lastActiveAt').lean();
    const allowed = ['GET', 'HEAD', 'DELETE'].includes(req.method) || ['/api/auth', '/api/account'].includes(req.baseUrl);
    if (account?.status === 'blocked' && !allowed) {
      res.status(403).json({
        success: false,
        error: { code: 'ACCOUNT_BLOCKED', message: `Your account is blocked. ${account.blockReason}`.trim() },
      });
      return;
    }
    if (account && Date.now() - (account.lastActiveAt?.getTime() ?? 0) > ACTIVE_NOTE_MS) {
      await User.updateOne({ firebaseUid }, { lastActiveAt: new Date() }, { timestamps: false });
    }
  } catch (error: any) {
    console.error('Account check failed:', error?.message);
    res.status(503).json({ success: false, error: { message: 'MedicoDocs is having trouble right now. Please try again in a minute.' } });
    return;
  }
  next();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;

  // For automated tests against a throwaway database. Never set ALLOW_DEV_USER anywhere else.
  if (process.env.ALLOW_DEV_USER === 'true' && !process.env.VERCEL && req.headers['x-dev-user-id'] && !authHeader) {
    req.user = {
      uid: String(req.headers['x-dev-user-id']),
      email: String(req.headers['x-dev-user-email'] || 'devuser@medicodocs.local'),
      name: String(req.headers['x-dev-user-name'] || 'Dev User'),
      emailVerified: true,
    };
    return admit(req, res, next);
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      error: { message: 'Unauthorized: Missing or invalid Bearer token.' },
    });
    return;
  }

  const token = authHeader.split(' ')[1];

  try {
    const auth = getAuth();
    const decodedToken = await auth.verifyIdToken(token);

    if (!decodedToken || !decodedToken.uid) {
      res.status(401).json({
        success: false,
        error: { message: 'Unauthorized: Invalid token payload missing user ID.' },
      });
      return;
    }

    req.user = {
      uid: decodedToken.uid,
      email: decodedToken.email || '',
      name: decodedToken.name || '',
      emailVerified: decodedToken.email_verified === true,
    };
  } catch (error: any) {
    console.error('Firebase token verification error:', error.message || error);
    res.status(401).json({
      success: false,
      error: { message: 'Unauthorized: Token verification failed or expired.' },
    });
    return;
  }

  await admit(req, res, next);
}
