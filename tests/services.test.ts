import { test } from 'node:test';
import assert from 'node:assert/strict';

import { env } from '../src/config/env';
import { isAdmin } from '../src/middlewares/auth';
import { recentDays, warningSigns } from '../src/services/adminStats';
import { adminPath, isAdminPath } from '../src/services/adminDoor';
import { isPhoto, ownPhotoName } from '../src/services/imageStore';
import { isOwnImageUrl } from '../src/services/aiService';
import { prepareChat, startStream } from '../src/services/assistantService';
import { chatModels, classifyGeminiError, isDailyQuotaError, markBusy, quietFirst, quotaDay, quotaResetsAt } from '../src/services/geminiService';
import { findMedicine } from '../src/services/medicineInfo';
import { decryptSecret, encryptSecret } from '../src/services/keyVault';
import { buildAliases, maskNames, revealNames } from '../src/services/nameMask';

env.KEY_ENCRYPTION_SECRET = 'test-secret-test-secret-test-secret-1234';

test('a saved key round-trips, and only for the user it belongs to', () => {
  const saved = encryptSecret('AIzaExampleKey', 'user-a');
  assert.equal(decryptSecret(saved, 'user-a'), 'AIzaExampleKey');
  assert.ok(!JSON.stringify(saved).includes('AIzaExampleKey'));
  assert.throws(() => decryptSecret(saved, 'user-b'));
  assert.throws(() => decryptSecret({ ...saved, tag: Buffer.alloc(16).toString('base64') }, 'user-a'));
  assert.notEqual(encryptSecret('AIzaExampleKey', 'user-a').ciphertext, saved.ciphertext);
});

test('only images in our own ImageKit library can be fetched', () => {
  const endpoint = 'https://ik.imagekit.io/demo';
  assert.equal(isOwnImageUrl('https://ik.imagekit.io/demo/medicodocs/a.jpg', endpoint), true);
  for (const bad of [
    'http://169.254.169.254/latest/meta-data',
    'http://ik.imagekit.io/demo/a.jpg',
    'https://ik.imagekit.io/demo-evil/a.jpg',
    'https://ik.imagekit.io/demo/../other/a.jpg',
    'https://ik.imagekit.io@evil.com/demo/a.jpg',
    'https://ik.imagekit.io.evil.com/demo/a.jpg',
    'not a url',
  ]) {
    assert.equal(isOwnImageUrl(bad, endpoint), false, bad);
  }
  assert.equal(isOwnImageUrl('https://ik.imagekit.io/demo/a.jpg', ''), false);
});

test('Google errors are told apart', () => {
  assert.equal(classifyGeminiError({ status: 400, message: 'API key not valid. API_KEY_INVALID' }), 'bad_key');
  assert.equal(classifyGeminiError({ status: 401, message: '' }), 'bad_key');
  assert.equal(classifyGeminiError({ status: 429, message: '' }), 'quota');
  assert.equal(classifyGeminiError({ status: 503, message: '' }), 'busy');
  assert.equal(classifyGeminiError({ status: 400, message: 'bad schema' }), 'other');
  assert.equal(quotaDay(new Date('2026-12-23T06:00:00Z')), '2026-12-22');
});

test('patient names are masked and restored, in both scripts', () => {
  const aliases = buildAliases(['Naznin Nahar', 'naznin  nahar', 'রহিমা খাতুন', 'Karim Ali', 'Kamal Ali']);
  assert.deepEqual(aliases.map((a) => a.code), ['Person-1', 'Person-2', 'Person-3', 'Person-4']);
  const masked = maskNames('Naznin and রহিমার ওষুধ, NAZNIN NAHAR, Ali, Nazninpur', aliases);
  assert.equal(masked, 'Person-1 and রহিমার ওষুধ, Person-1, Ali, Nazninpur');
  assert.equal(maskNames('রহিমা খাতুন', aliases), 'Person-2');
  assert.equal(revealNames('Person-2 / Person-9', aliases), 'রহিমা খাতুন / Person-9');
});

test('nothing sent to Google contains a patient name', () => {
  const records = Array.from({ length: 20 }, (_, i) => ({
    _id: `id${i}`,
    documentType: 'prescription',
    patientName: i % 2 ? 'Naznin Nahar' : 'Tanvir Hossain',
    relationship: i % 2 ? 'Mother' : 'Self',
    visitDate: `2026-01-${String(i + 1).padStart(2, '0')}`,
    medicines: [{ name: i === 5 ? 'Losectil' : 'Napa' }],
    medicinesOrNotes: 'Naznin has fever',
  }));
  const chat = prepareChat(
    { question: 'Does Naznin take Losectil?', history: [{ role: 'user', text: 'Tanvir Hossain?' }], language: 'bn' },
    records
  );
  const sent = JSON.stringify(chat.contents);
  assert.ok(!/naznin|tanvir/i.test(sent));
  assert.match(sent, /Losectil/);
  assert.match(sent, /Answer in Bangla/);
  // Six in full, the rest as one line each.
  assert.equal(sent.match(/Prescription — Date/g)?.length, 6);
  assert.equal(chat.sources.length, 20);
  assert.equal(chat.sources[0].ref, 'R1');
});

test('Bangla family words find that person when the history is long', () => {
  const records = Array.from({ length: 20 }, (_, i) => ({
    _id: `id${i}`,
    documentType: 'prescription',
    patientName: i === 19 ? 'Naznin Nahar' : 'Tanvir Hossain',
    relationship: i === 19 ? 'Mother' : 'Self',
  }));
  const chat = prepareChat({ question: 'আম্মুর ওষুধ কী কী?', history: [], language: 'auto' }, records);
  assert.equal(chat.sources[0].recordId, 'id19');
});

test('the daily limit resets at midnight Pacific, in winter and summer', () => {
  assert.equal(quotaResetsAt(new Date('2026-12-24T03:20:00Z')).toISOString(), '2026-12-24T08:00:00.000Z');
  assert.equal(quotaResetsAt(new Date('2026-07-10T09:20:00Z')).toISOString(), '2026-07-11T07:00:00.000Z');
  assert.equal(isDailyQuotaError({ message: '"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"' }), true);
  assert.equal(isDailyQuotaError({ message: '"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"' }), false);
});

test('medicines are matched by exact brand name only', () => {
  assert.equal(findMedicine('Napa')?.generic, 'Paracetamol');
  assert.equal(findMedicine('Tab. Napa 500 mg')?.generic, 'Paracetamol');
  assert.equal(findMedicine('Cap. Seclo')?.generic, 'Omeprazole');
  assert.equal(findMedicine('Tab. Sergel 20')?.generic, 'Esomeprazole');
  // Sold as an antibiotic and as a painkiller under one name, so neither is shown.
  for (const unknown of ['Vib', 'Napaa', 'Tab.', '', '[Unclear - verify manually]', 'constructor']) assert.equal(findMedicine(unknown), null);
});

test('a silent model is dropped, and a long answer is not', async () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const user = new AbortController().signal;
  async function* silent() { await wait(200); yield { text: 'late' }; }
  await assert.rejects(startStream(async () => silent(), user, 30, 30), (err) => classifyGeminiError(err) === 'busy');

  async function* slowButAlive() { for (const text of ['a', 'b', 'c', 'd']) { await wait(20); yield { text }; } }
  let answer = '';
  for await (const chunk of await startStream(async () => slowButAlive(), user, 60, 60)) answer += chunk.text;
  assert.equal(answer, 'abcd');

  markBusy('x', 1000);
  assert.deepEqual(quietFirst(['x', 'y'], 2000), ['y', 'x']);
  assert.deepEqual(quietFirst(['x', 'y'], 70_000), ['x', 'y']);
});

test('every saved record reaches the assistant, at least in brief', () => {
  const records = Array.from({ length: 30 }, (_, i) => ({ _id: `r${i}`, documentType: 'prescription', patientName: 'Rahima Khatun', doctorName: `Dr. No${i}`, visitDate: '2026-01-01', medicines: [{ name: `Med${i}` }] }));
  const chat = prepareChat({ question: 'Med29?', history: [], language: 'en' }, records);
  const sent = JSON.stringify(chat.contents);
  for (let i = 0; i < 30; i++) assert.ok(sent.includes(`Med${i}`), `Med${i} missing`);
  assert.ok(!sent.includes('Rahima'));
  assert.equal(chat.sources.length, 30);
  assert.equal(chat.sources[0].recordId, 'r29');
});

test('only a verified admin email opens the admin side', () => {
  env.ADMIN_EMAILS = ['boss@example.com'];
  const user = { uid: 'u', name: '', email: 'Boss@example.com', emailVerified: true };
  assert.equal(isAdmin(user), true);
  assert.equal(isAdmin({ ...user, emailVerified: false }), false);
  assert.equal(isAdmin({ ...user, email: 'other@example.com' }), false);
  env.ADMIN_EMAILS = [];
  assert.equal(isAdmin({ ...user, email: '' }), false);
});

test('normal use raises no warning signs, heavy use does', () => {
  const normal = { records: 40, recordsToday: 5, photos: 45, photoBytes: 3e7, uploadsToday: 6, aiToday: 20, daysAtLimit: 1 };
  assert.deepEqual(warningSigns(normal, 30), []);
  assert.equal(warningSigns({ ...normal, records: 2, photos: 400, photoBytes: 5e8, aiToday: 900, daysAtLimit: 6 }, 30).length, 4);
  assert.deepEqual(recentDays(3, new Date('2026-03-09T12:00:00Z')), ['2026-03-07', '2026-03-08', '2026-03-09']);
});

test('uploads take photos only, and the model choice cannot be made up', () => {
  assert.equal(isPhoto('data:image/jpeg;base64,AAAA'), true);
  for (const bad of ['https://evil.example/a.jpg', 'data:text/html;base64,AAAA', 'data:image/svg+xml;base64,AAAA', 42, undefined]) assert.equal(isPhoto(bad), false);
  assert.equal(chatModels('gemini-3.6-flash')[0], 'gemini-3.6-flash');
  assert.deepEqual(chatModels('expensive-model'), chatModels(undefined));
});

test('the admin address is long, steady and only matches itself', () => {
  const path = adminPath()!;
  assert.match(path, /^[0-9a-f]{24}$/);
  assert.equal(adminPath(), path);
  assert.equal(isAdminPath(path), true);
  for (const bad of ['', 'admin', path.slice(1), `${path}0`, path.replace(/.$/, (c) => (c === '0' ? '1' : '0')), 'é'.repeat(24)]) {
    assert.equal(isAdminPath(bad), false, bad);
  }
});

test('only photos in the person’s own folder can be deleted', () => {
  const at = 'https://ik.imagekit.io/demo';
  assert.equal(ownPhotoName(`${at}/medicodocs/user_a/document_1.webp`, 'a', at), 'document_1.webp');
  for (const bad of [
    `${at}/medicodocs/user_b/document_1.webp`,
    `${at}/medicodocs/user_a/../user_b/x.jpg`,
    `${at}/medicodocs/user_a/%2e%2e/x.jpg`,
    `${at}/medicodocs/user_a/`,
    'https://evil.com/medicodocs/user_a/x.jpg',
    undefined,
  ]) {
    assert.equal(ownPhotoName(bad, 'a', at), null, String(bad));
  }
});
