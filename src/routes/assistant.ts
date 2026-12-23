import { Router, Request, Response } from 'express';
import { requireAuth } from '../middlewares/auth';
import { MedicalRecord } from '../models/MedicalRecord';
import {
  answerMedicalQuestion,
  AnswerLanguage,
  IChatRequest,
  IChatTurn,
  IPreparedChat,
  prepareChat,
  streamAnswer,
} from '../services/assistantService';
import { chatModels, markBusy, sendAiError } from '../services/geminiService';

const router = Router();

// All assistant routes require valid authentication
router.use(requireAuth);

const MAX_MESSAGE_LENGTH = 2000;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_TEXT = 3000;

function parseHistory(value: unknown): IChatTurn[] {
  if (!Array.isArray(value)) return [];
  const turns = value
    .filter((t) => (t?.role === 'user' || t?.role === 'assistant') && typeof t.text === 'string' && t.text.trim())
    .slice(-MAX_HISTORY_TURNS)
    .map((t) => ({ role: t.role, text: t.text.slice(0, MAX_HISTORY_TEXT) }));
  // Gemini expects a conversation to open with the user.
  while (turns.length > 0 && turns[0].role !== 'user') turns.shift();
  return turns;
}

/** Validates the body and loads this user's records. Answers the request itself when invalid. */
async function readChat(req: Request, res: Response): Promise<IPreparedChat | null> {
  const { message, history, language, patientName } = req.body ?? {};
  const question = typeof message === 'string' ? message.trim() : '';
  if (!question || question.length > MAX_MESSAGE_LENGTH) {
    res.status(400).json({
      success: false,
      error: { message: question ? `Please keep the question under ${MAX_MESSAGE_LENGTH} characters.` : 'Please type a question.' },
    });
    return null;
  }

  // Scoped strictly to the authenticated user — identical isolation pattern to /api/records.
  const filter: { userId: string; patientName?: string } = { userId: req.user!.uid };
  if (typeof patientName === 'string' && patientName) filter.patientName = patientName;
  const records = await MedicalRecord.find(filter).sort({ effectiveDate: -1, createdAt: -1 }).lean();

  const request: IChatRequest = {
    question,
    history: parseHistory(history),
    language: (['bn', 'en'].includes(language) ? language : 'auto') as AnswerLanguage,
  };
  return prepareChat(request, records);
}

/**
 * POST /api/assistant/stream
 * Answers from the user's own records, streamed as one JSON object per line:
 *   {type:'meta', sources, people, recordCount} → {type:'delta', text}… ('restart' = forget the text so far) → {type:'done', keySource, model, tokens}
 * Nothing about the conversation is stored on the server.
 */
router.post('/stream', async (req: Request, res: Response): Promise<void> => {
  const abort = new AbortController();
  res.on('close', () => abort.abort());

  try {
    const chat = await readChat(req, res);
    if (!chat) return;

    const models = chatModels(req.body.model);
    let run = await streamAnswer(req.user!.uid, chat, abort.signal, models);

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    const send = (event: object) => res.write(`${JSON.stringify(event)}\n`);

    send({ type: 'meta', sources: chat.sources, people: chat.aliases, recordCount: chat.recordCount });
    let tokens = 0;
    const relay = async () => {
      for await (const chunk of run.result) {
        // Google repeats the running total, so the last one is the whole cost.
        tokens = chunk.usageMetadata?.totalTokenCount ?? tokens;
        if (chunk.text) send({ type: 'delta', text: chunk.text });
      }
    };
    try {
      await relay();
    } catch (error: any) {
      if (abort.signal.aborted) throw error;
      // Google dropped the answer halfway. Start it again, once, on another model.
      console.error(`[AI] ${run.model} stopped halfway, starting again`);
      markBusy(run.model);
      run = await streamAnswer(req.user!.uid, chat, abort.signal, models.filter((m) => m !== run.model));
      send({ type: 'restart' });
      await relay();
    }
    send({ type: 'done', keySource: run.keySource, model: run.model, tokens });
    res.end();
  } catch (error: any) {
    if (abort.signal.aborted) return; // The user pressed stop or closed the page.
    if (!res.headersSent) return sendAiError(res, error);
    console.error('[AI] Stream interrupted:', error?.status ?? 'none');
    res.end(`${JSON.stringify({ type: 'error', message: 'The answer was cut off. Please try again.' })}\n`);
  }
});

/** POST /api/assistant/chat — the same answer in one piece, kept for older app versions. */
router.post('/chat', async (req: Request, res: Response): Promise<void> => {
  try {
    const chat = await readChat(req, res);
    if (!chat) return;
    const answer = await answerMedicalQuestion(req.user!.uid, chat);
    res.json({
      success: true,
      data: { answer, recordCount: chat.recordCount, recordsConsidered: chat.sources.length },
    });
  } catch (error: any) {
    sendAiError(res, error);
  }
});

export default router;
