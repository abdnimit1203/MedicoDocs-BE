import ImageKit from 'imagekit';
import { env } from '../config/env';
import { IImageRef, MedicalRecord } from '../models/MedicalRecord';
import { User } from '../models/User';

/** Every uploaded file lives under this one folder. This is the only place that knows it. */
const ROOT_FOLDER = '/medicodocs';
const userFolder = (userId: string) => `${ROOT_FOLDER}/user_${userId}`;

export function getImageKit(): ImageKit | null {
  const publicKey = process.env.NEXT_PUBLIC_IMAGEKIT_PUBLIC_KEY || process.env.IMAGEKIT_PUBLIC_KEY || '';
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY || '';
  if (!publicKey || !privateKey || !env.IMAGEKIT_URL_ENDPOINT) return null;
  return new ImageKit({ publicKey, privateKey, urlEndpoint: env.IMAGEKIT_URL_ENDPOINT });
}

function requireImageKit(): ImageKit {
  const ik = getImageKit();
  if (!ik) throw new Error('ImageKit is not set up.');
  return ik;
}

/** Photos only. ImageKit would also take a web address or any other file, which would make this a free file host. */
export const isPhoto = (file: unknown): file is string =>
  typeof file === 'string' && /^data:image\/(jpeg|png|webp|heic|heif);base64,[A-Za-z0-9+/=\s]+$/.test(file);

export function uploadPhoto(ik: ImageKit, userId: string, file: string) {
  const type = file.slice('data:image/'.length, file.indexOf(';'));
  return ik.upload({ file, fileName: `document_${Date.now()}.${type === 'jpeg' ? 'jpg' : type}`, folder: userFolder(userId) });
}

/** What a user really has stored, including photos of records they have since deleted. */
export async function measurePhotos(userId: string): Promise<{ count: number; bytes: number }> {
  const ik = requireImageKit();
  const PAGE = 1000;
  let count = 0;
  let bytes = 0;
  for (let skip = 0; ; skip += PAGE) {
    const files = await ik.listFiles({ path: userFolder(userId), limit: PAGE, skip });
    count += files.length;
    for (const file of files) bytes += 'size' in file ? Number(file.size) || 0 : 0;
    if (files.length < PAGE) return { count, bytes };
  }
}

/** Measures one account's photos and saves the result on it. */
export async function recountPhotos(userId: string) {
  const { count, bytes } = await measurePhotos(userId);
  await User.updateOne({ firebaseUid: userId }, { photoCount: count, photoBytes: bytes, photosCountedAt: new Date() });
  return { count, bytes };
}

/** The file name, if this address is a photo in this user's own folder. */
export function ownPhotoName(url: unknown, userId: string, endpoint = env.IMAGEKIT_URL_ENDPOINT): string | null {
  const start = `${endpoint.replace(/\/$/, '')}${userFolder(userId)}/`;
  if (!endpoint || typeof url !== 'string' || !url.startsWith(start)) return null;
  const name = url.slice(start.length).split('?')[0];
  return /^[\w.-]+$/.test(name) ? name : null;
}

/** Finds the stored file behind a saved photo, but only inside this user's own folder. */
async function findPhoto(ik: ImageKit, userId: string, image: IImageRef) {
  const name = ownPhotoName(image.url, userId);
  if (!name) return null;
  const filePath = `${userFolder(userId)}/${name}`;
  if (image.fileId && /^[a-z0-9]+$/i.test(image.fileId)) {
    try {
      const file = await ik.getFileDetails(image.fileId);
      if (file.filePath === filePath) return file;
    } catch (err: any) {
      const status = err?.$ResponseMetadata?.statusCode;
      if (status !== 404 && status !== 400) throw err;
    }
  }
  // Photos saved before file ids were kept.
  const found = await ik.listFiles({ path: userFolder(userId), name, limit: 5 });
  return found.find((f): f is typeof f & { fileId: string; size: number } => 'fileId' in f && (f as any).filePath === filePath) ?? null;
}

/**
 * Deletes one photo from ImageKit for good, unless another record still shows it.
 * Returns the bytes freed. Throws when ImageKit can't be reached, so callers keep the link.
 */
export async function deletePhoto(userId: string, image?: IImageRef | null, recordId?: unknown): Promise<number> {
  if (!image?.url) return 0;
  const used = await MedicalRecord.exists({ userId, 'imageRef.url': image.url, ...(recordId ? { _id: { $ne: recordId } } : {}) });
  if (used) return 0;
  const ik = requireImageKit();
  const file = await findPhoto(ik, userId, image);
  if (!file) return 0;
  await ik.deleteFile(file.fileId);
  // The CDN may keep showing a copy for a while; ask it not to. Not worth failing over.
  ik.purgeCache(image.url).catch(() => {});
  const size = Number(file.size) || 0;
  await User.updateOne({ firebaseUid: userId }, [
    {
      $set: {
        photoCount: { $max: [0, { $subtract: [{ $ifNull: ['$photoCount', 0] }, 1] }] },
        photoBytes: { $max: [0, { $subtract: [{ $ifNull: ['$photoBytes', 0] }, size] }] },
      },
    },
  ]);
  return size;
}
