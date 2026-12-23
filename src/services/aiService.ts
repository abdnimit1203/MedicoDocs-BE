import { Type, Schema } from '@google/genai';
import { env } from '../config/env';
import { AiError, runGemini, SCAN_MODELS } from './geminiService';

export interface IExtractedMedicine {
  name: string;
  strength?: string;
  frequency?: string;
  duration?: string;
  instructions?: string;
}

export interface IPrescriptionAnalysisResult {
  doctorName?: string;
  doctorSpecialty?: string;
  clinicLocation?: string;
  patientName?: string;
  visitDate?: string;
  prescriptionDate?: string;
  category?: string;
  clinicalNotes?: string;
  medicines: IExtractedMedicine[];
  confidenceScore: number;
  uncertainFields: string[];
}

export interface IExtractedTestResultItem {
  parameter: string;
  value: string;
  unit?: string;
  referenceRange?: string;
  flag?: string;
}

export interface ITestReportAnalysisResult {
  testName?: string;
  reportDate?: string;
  labName?: string;
  patientName?: string;
  summaryResult?: string;
  testResults: IExtractedTestResultItem[];
  confidenceScore: number;
  uncertainFields: string[];
}

// JSON Schema definition for Prescription Analysis
const prescriptionSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    doctorName: { type: Type.STRING, description: "Doctor's full name if visible" },
    doctorSpecialty: { type: Type.STRING, description: "Medical specialty (e.g., Cardiology, Dermatology, General Medicine)" },
    clinicLocation: { type: Type.STRING, description: "Hospital or clinic name/location if visible" },
    patientName: { type: Type.STRING, description: "Patient's name if visible" },
    visitDate: { type: Type.STRING, description: "Date of visit in YYYY-MM-DD format if visible" },
    prescriptionDate: { type: Type.STRING, description: "Prescription date in YYYY-MM-DD format if visible" },
    category: { type: Type.STRING, description: "Document category: General, Disease, Condition, or Specialty" },
    clinicalNotes: { type: Type.STRING, description: "Diagnosis, medical condition, doctor advice, and clinical notes text" },
    medicines: {
      type: Type.ARRAY,
      description: "List of prescribed medicines extracted from the document",
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING, description: "Exact medicine name as written" },
          strength: { type: Type.STRING, description: "Dosage/strength (e.g. 500mg, 10ml, 5mg)" },
          frequency: { type: Type.STRING, description: "Frequency (e.g. Once daily, 1-0-1, 3 times/day)" },
          duration: { type: Type.STRING, description: "Duration (e.g. 5 days, 1 month, 7 days)" },
          instructions: { type: Type.STRING, description: "Special instructions (e.g. After food, Before bedtime)" },
        },
        // Every field is required so a dose that is on the paper can't be silently skipped.
        required: ['name', 'strength', 'frequency', 'duration', 'instructions'],
      },
    },
    confidenceScore: { type: Type.NUMBER, description: "Overall confidence score between 0.0 and 1.0" },
    uncertainFields: {
      type: Type.ARRAY,
      description: "List of field names that were unreadable, handwritten, or low confidence",
      items: { type: Type.STRING },
    },
  },
  required: ['medicines', 'confidenceScore', 'uncertainFields'],
};

// JSON Schema definition for Diagnostic Test Report Analysis
const testReportSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    testName: { type: Type.STRING, description: "Overall test/report name (e.g., Complete Blood Count, Lipid Profile, Thyroid Panel)" },
    reportDate: { type: Type.STRING, description: "Report or collection date in YYYY-MM-DD format" },
    labName: { type: Type.STRING, description: "Diagnostic lab, hospital, or center name" },
    patientName: { type: Type.STRING, description: "Patient's name if visible" },
    summaryResult: { type: Type.STRING, description: "Summary conclusions, overall findings, or doctor notes" },
    testResults: {
      type: Type.ARRAY,
      description: "Extracted individual test parameter measurements",
      items: {
        type: Type.OBJECT,
        properties: {
          parameter: { type: Type.STRING, description: "Test parameter name (e.g., Hemoglobin, Glucose, Cholesterol)" },
          value: { type: Type.STRING, description: "Measured value (e.g., 14.2, 110, 200)" },
          unit: { type: Type.STRING, description: "Measurement unit (e.g., g/dL, mg/dL, mmol/L)" },
          referenceRange: { type: Type.STRING, description: "Normal reference range (e.g., 12.0 - 16.0)" },
          flag: { type: Type.STRING, description: "Indicator: NORMAL, HIGH, LOW, or ABNORMAL" },
        },
        required: ['parameter', 'value', 'unit', 'referenceRange', 'flag'],
      },
    },
    confidenceScore: { type: Type.NUMBER, description: "Overall confidence score between 0.0 and 1.0" },
    uncertainFields: {
      type: Type.ARRAY,
      description: "List of field names or parameters that were unreadable",
      items: { type: Type.STRING },
    },
  },
  required: ['testResults', 'confidenceScore', 'uncertainFields'],
};

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const badImage = (message: string) => new AiError('AI_FAILED', message, 400);

/** Only images in our own ImageKit library may be fetched; anything else is a way into the server's network. */
export function isOwnImageUrl(value: string, endpoint = env.IMAGEKIT_URL_ENDPOINT): boolean {
  try {
    const url = new URL(value);
    const base = new URL(endpoint);
    const basePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
    return url.protocol === 'https:' && url.host === base.host && !url.username && url.pathname.startsWith(basePath);
  } catch {
    return false;
  }
}

async function processImageInput(imageInput: unknown): Promise<{ mimeType: string; data: string }> {
  if (typeof imageInput !== 'string') throw badImage('No readable image was sent.');

  const inline = /^data:(image\/[a-z.+-]+);base64,(.+)$/is.exec(imageInput);
  if (inline) return { mimeType: inline[1], data: inline[2] };

  if (!isOwnImageUrl(imageInput)) throw badImage('Please upload the document image to MedicoDocs first.');

  const response = await fetch(imageInput, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw badImage(`The saved image could not be opened (HTTP ${response.status}).`);
  const mimeType = response.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!mimeType.startsWith('image/') || buffer.length > MAX_IMAGE_BYTES) {
    throw badImage('This file is not an image, or it is too large to read.');
  }
  return { mimeType, data: buffer.toString('base64') };
}

async function extractFromImage<T extends { confidenceScore: number; uncertainFields: string[] }>(
  userId: string,
  imageInput: unknown,
  prompt: string,
  responseSchema: Schema
): Promise<T> {
  const inlineData = await processImageInput(imageInput);
  const { result } = await runGemini(userId, SCAN_MODELS, async (ai, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData }] }],
      // Temperature 0: copying a document should not be creative.
      config: { responseMimeType: 'application/json', responseSchema, temperature: 0 },
    });
    return JSON.parse(response.text || '') as T;
  });
  if (!Array.isArray(result.uncertainFields)) result.uncertainFields = [];
  if (typeof result.confidenceScore !== 'number') result.confidenceScore = 0;
  return result;
}

const PRESCRIPTION_PROMPT = `You are a high-precision medical prescription document OCR and intelligence parser for MedicoDocs.

CRITICAL SAFETY & ACCURACY RULES:
1. Extract ONLY text that is actually visible and readable in this prescription image.
2. NEVER invent missing medicine names, dosages, or patient info.
3. NEVER guess unreadable text as fact. If text is unreadable or uncertain, list the field name in 'uncertainFields' and mark the field value as "[Unclear - verify manually]".
4. NEVER recommend new medicines, treatments, or alter the doctor's original prescription.
5. Extract all visible prescribed medicines, one entry per medicine line on the paper, in the same order. Never list the same line twice. The dose schedule is often on the line below the name.
   - name: only the medicine name with its form, e.g. "Tab. Napa".
   - strength: only the amount and unit, e.g. "500 mg".
   - frequency: copy the schedule as written, e.g. "1+0+1".
   - duration and instructions: as written, e.g. "7 days", "after food".
   If a detail is not on the paper, use an empty string. If it is there but you cannot read it, use "[Unclear - verify manually]".
6. Extract doctor name, specialty, clinic/hospital and dates.
7. clinicalNotes: everything else the doctor wrote, one point per line, each starting with its heading, e.g. "Complaints: Fever 3 days", "Examination: BP 150/90", "Diagnosis: ...", "Tests: CBC", "Advice: ...". Leave out headings that are not on the paper, and do not repeat the medicines.

Parse the image and return the structured JSON data strictly matching the requested schema.`;

const TEST_REPORT_PROMPT = `You are an expert diagnostic test report OCR and laboratory intelligence parser for MedicoDocs.

CRITICAL SAFETY & ACCURACY RULES:
1. Extract ONLY measurement parameters, values, reference ranges, and lab info actually visible in this diagnostic report.
2. NEVER invent missing test values or reference ranges.
3. NEVER guess unreadable test names or numbers as fact. Mark uncertain fields in 'uncertainFields'.
4. Extract test name (e.g. Complete Blood Count, Lipid Profile, Thyroid Test), lab/hospital name, report date, and summary findings.
5. Extract individual test parameters with their measured value, unit, reference range, and flag (NORMAL, HIGH, LOW, or ABNORMAL). One entry per line of the report, never repeated. Use an empty string for a detail that is not printed.

Parse the image and return the structured JSON data strictly matching the requested schema.`;

export async function analyzePrescriptionImage(userId: string, image: unknown): Promise<IPrescriptionAnalysisResult> {
  const data = await extractFromImage<IPrescriptionAnalysisResult>(userId, image, PRESCRIPTION_PROMPT, prescriptionSchema);
  if (!Array.isArray(data.medicines)) data.medicines = [];
  return data;
}

export async function analyzeTestReportImage(userId: string, image: unknown): Promise<ITestReportAnalysisResult> {
  const data = await extractFromImage<ITestReportAnalysisResult>(userId, image, TEST_REPORT_PROMPT, testReportSchema);
  if (!Array.isArray(data.testResults)) data.testResults = [];
  return data;
}
