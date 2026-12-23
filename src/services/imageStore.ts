import ImageKit from 'imagekit';
import { env } from '../config/env';

/** Every uploaded file lives under this one folder. This is the only place that knows it. */
const ROOT_FOLDER = '/medicodocs';
const userFolder = (userId: string) => `${ROOT_FOLDER}/user_${userId}`;

export function getImageKit(): ImageKit | null {
  const publicKey = process.env.NEXT_PUBLIC_IMAGEKIT_PUBLIC_KEY || process.env.IMAGEKIT_PUBLIC_KEY || '';
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY || '';
  if (!publicKey || !privateKey || !env.IMAGEKIT_URL_ENDPOINT) return null;
  return new ImageKit({ publicKey, privateKey, urlEndpoint: env.IMAGEKIT_URL_ENDPOINT });
}

/** Photos only. ImageKit would also take a web address or any other file, which would make this a free file host. */
export const isPhoto = (file: unknown): file is string =>
  typeof file === 'string' && /^data:image\/(jpeg|png|webp|heic|heif);base64,[A-Za-z0-9+/=\s]+$/.test(file);

export function uploadPhoto(ik: ImageKit, userId: string, file: string) {
  return ik.upload({ file, fileName: `document_${Date.now()}.jpg`, folder: userFolder(userId) });
}

/** What a user really has stored, including photos of records they have since deleted. */
export async function measurePhotos(userId: string): Promise<{ count: number; bytes: number }> {
  const ik = getImageKit();
  if (!ik) throw new Error('ImageKit is not set up.');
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
