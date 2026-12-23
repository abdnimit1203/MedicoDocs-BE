import { test } from 'node:test';
import assert from 'node:assert/strict';

import { env } from '../src/config/env';
import { isOwnImageUrl } from '../src/services/aiService';
import { prepareChat } from '../src/services/assistantService';
import { classifyGeminiError, quotaDay } from '../src/services/geminiService';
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
  assert.ok(chat.sources.length <= 6);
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
