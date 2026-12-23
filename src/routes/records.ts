import { Router, Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth';
import { AiUsage } from '../models/AiUsage';
import { IImageRef, MedicalRecord } from '../models/MedicalRecord';
import { User } from '../models/User';
import { analyzePrescriptionImage, analyzeTestReportImage } from '../services/aiService';
import { quotaDay, sendAiError } from '../services/geminiService';
import { deletePhoto, getImageKit, isPhoto, uploadPhoto } from '../services/imageStore';

const router = Router();

// All record routes require valid authentication
router.use(requireAuth);

/**
 * Computes the denormalized sort key: visitDate ?? prescriptionDate ?? now.
 * Written once at create/update time so GET / can sort with a plain indexed
 * field instead of recomputing a coalesce on every read.
 */
function computeEffectiveDate(visitDate?: string, prescriptionDate?: string): Date {
  if (visitDate) return new Date(visitDate);
  if (prescriptionDate) return new Date(prescriptionDate);
  return new Date();
}

/**
 * POST /api/records/analyze-prescription
 * Gemini AI Prescription Image Analysis (Requires Auth)
 */
router.post('/analyze-prescription', async (req: Request, res: Response): Promise<void> => {
  try {
    const { imageUrl, file } = req.body;
    const imageInput = imageUrl || file;

    if (!imageInput) {
      res.status(400).json({
        success: false,
        error: { message: 'Image URL or base64 image data is required for AI analysis.' },
      });
      return;
    }

    const analysisResult = await analyzePrescriptionImage(req.user!.uid, imageInput);

    res.json({
      success: true,
      data: analysisResult,
    });
  } catch (error: any) {
    sendAiError(res, error);
  }
});

/**
 * POST /api/records/analyze-test-report
 * Gemini AI Diagnostic Test Report Analysis (Requires Auth)
 */
router.post('/analyze-test-report', async (req: Request, res: Response): Promise<void> => {
  try {
    const { imageUrl, file } = req.body;
    const imageInput = imageUrl || file;

    if (!imageInput) {
      res.status(400).json({
        success: false,
        error: { message: 'Image URL or base64 image data is required for AI analysis.' },
      });
      return;
    }

    const analysisResult = await analyzeTestReportImage(req.user!.uid, imageInput);

    res.json({
      success: true,
      data: analysisResult,
    });
  } catch (error: any) {
    sendAiError(res, error);
  }
});

/**
 * POST /api/records/upload-image
 * Backend-assisted ImageKit base64 image upload fallback
 */
router.post('/upload-image', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.uid;
    const { file } = req.body;
    if (!isPhoto(file)) {
      res.status(400).json({ success: false, error: { message: 'Please choose a JPG or PNG photo.' } });
      return;
    }

    const ik = getImageKit();
    if (!ik) {
      res.status(503).json({ success: false, error: { message: 'Photo storage is not set up on the server.' } });
      return;
    }

    const today = { userId, day: quotaDay() };
    const { uploads } = await AiUsage.findOneAndUpdate(today, { $inc: { uploads: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
    if (uploads > env.DAILY_UPLOAD_LIMIT) {
      await AiUsage.updateOne(today, { $inc: { uploads: -1 } });
      res.status(429).json({ success: false, error: { message: `You can upload ${env.DAILY_UPLOAD_LIMIT} photos a day. Please try again tomorrow.` } });
      return;
    }

    const uploadResponse = await uploadPhoto(ik, userId, file);
    await User.updateOne({ firebaseUid: userId }, { $inc: { photoCount: 1, photoBytes: uploadResponse.size || 0 } });

    res.json({
      success: true,
      data: {
        url: uploadResponse.url,
        thumbnail: uploadResponse.thumbnailUrl || uploadResponse.url,
        fileId: uploadResponse.fileId,
        dimensions: {
          width: uploadResponse.width || 0,
          height: uploadResponse.height || 0,
        },
      },
    });
  } catch (error: any) {
    console.error('ImageKit upload error:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to upload image to ImageKit.' },
    });
  }
});

/** Deletes a photo that no record needs any more. The record is already saved, so a failure is only logged. */
async function cleanUpPhoto(userId: string, image?: IImageRef | null) {
  try {
    await deletePhoto(userId, image);
  } catch (err: any) {
    console.error('Could not delete an unused photo:', err?.message);
  }
}

/**
 * DELETE /api/records/photos/unsaved
 * Drops a photo that was uploaded but never saved with a record.
 */
router.delete('/photos/unsaved', async (req: Request, res: Response): Promise<void> => {
  const { url, fileId } = req.body ?? {};
  if (typeof url === 'string') await cleanUpPhoto(req.user!.uid, { url, fileId: typeof fileId === 'string' ? fileId : undefined });
  res.json({ success: true });
});

/**
 * DELETE /api/records/photos
 * Deletes the photos of the given records for good. The typed text stays.
 */
router.delete('/photos', async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.uid;
  const ids = req.body?.recordIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20 || !ids.every((id) => typeof id === 'string' && isValidObjectId(id))) {
    res.status(400).json({ success: false, error: { message: 'Please choose up to 20 records.' } });
    return;
  }
  try {
    const records = await MedicalRecord.find({ _id: { $in: ids }, userId, 'imageRef.url': { $nin: ['', null] } }).select('imageRef');
    const results = await Promise.allSettled(
      records.map(async (record) => {
        const freed = await deletePhoto(userId, record.imageRef, record._id);
        await MedicalRecord.updateOne({ _id: record._id, userId }, { $set: { imageRef: { url: '', thumbnail: '' } } });
        return freed;
      })
    );
    const done = results.filter((r): r is PromiseFulfilledResult<number> => r.status === 'fulfilled');
    if (done.length < results.length) console.error(`Could not delete ${results.length - done.length} photos.`);
    res.json({
      success: true,
      data: { deleted: done.length, failed: results.length - done.length, freedBytes: done.reduce((sum, r) => sum + r.value, 0) },
    });
  } catch (error: any) {
    console.error('Error deleting photos:', error.message || error);
    res.status(500).json({ success: false, error: { message: 'Failed to delete the photos.' } });
  }
});

/**
 * POST /api/records
 * Create a new medical record (Prescription or Test Report)
 */
router.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.uid;
    const {
      patientName,
      relationship,
      documentType,
      doctorName,
      doctorSpecialty,
      clinicLocation,
      visitDate,
      prescriptionDate,
      category,
      medicinesOrNotes,
      imageRef,
      medicines,
      testName,
      labName,
      testsOrdered,
      followUpDate,
      testResults,
    } = req.body;

    if (!patientName || typeof patientName !== 'string' || !patientName.trim()) {
      res.status(400).json({
        success: false,
        error: { message: 'patientName is required and must be a valid string.' },
      });
      return;
    }

    if (documentType === 'visit') {
      res.status(400).json({
        success: false,
        error: { message: "Visit records are no longer supported. Use 'prescription' or 'test_report'." },
      });
      return;
    }

    const record = new MedicalRecord({
      userId,
      patientName: patientName.trim(),
      relationship: relationship || 'Self',
      documentType: documentType || 'prescription',
      doctorName: doctorName ? String(doctorName).trim() : '',
      doctorSpecialty: doctorSpecialty ? String(doctorSpecialty).trim() : '',
      clinicLocation: clinicLocation ? String(clinicLocation).trim() : '',
      visitDate: visitDate ? new Date(visitDate) : null,
      prescriptionDate: prescriptionDate ? new Date(prescriptionDate) : null,
      effectiveDate: computeEffectiveDate(visitDate, prescriptionDate),
      category: category ? String(category).trim() : 'General',
      medicinesOrNotes: medicinesOrNotes ? String(medicinesOrNotes).trim() : '',
      imageRef: imageRef || { url: '', thumbnail: '', dimensions: { width: 0, height: 0 } },
      medicines: Array.isArray(medicines) ? medicines : [],
      testName: testName ? String(testName).trim() : '',
      labName: labName ? String(labName).trim() : '',
      testsOrdered: testsOrdered ? String(testsOrdered).trim() : '',
      followUpDate: followUpDate ? new Date(followUpDate) : null,
      testResults: Array.isArray(testResults) ? testResults : [],
    });

    await record.save();

    res.status(201).json({
      success: true,
      data: record,
    });
  } catch (error: any) {
    console.error('Error creating medical record:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to create medical record.' },
    });
  }
});

/**
 * GET /api/records
 * List all medical records for the authenticated user
 */
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.uid;
    const { relationship, category, documentType, doctor, search, year, month } = req.query;

    const filter: any = { userId };

    if (relationship && relationship !== 'All') {
      filter.relationship = String(relationship);
    }

    if (documentType && documentType !== 'All') {
      filter.documentType = String(documentType);
    }

    if (category && category !== 'All') {
      filter.category = String(category);
    }

    if (doctor && doctor !== 'All') {
      filter.doctorName = String(doctor);
    }

    if (search) {
      const searchRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { patientName: searchRegex },
        { doctorName: searchRegex },
        { doctorSpecialty: searchRegex },
        { clinicLocation: searchRegex },
        { medicinesOrNotes: searchRegex },
        { category: searchRegex },
        { testName: searchRegex },
        { labName: searchRegex },
        { 'medicines.name': searchRegex },
        { 'testResults.parameter': searchRegex },
      ];
    }

    if (year) {
      const yearNum = parseInt(String(year), 10);
      if (!isNaN(yearNum)) {
        const startOfYear = new Date(Date.UTC(yearNum, 0, 1));
        const endOfYear = new Date(Date.UTC(yearNum, 11, 31, 23, 59, 59, 999));

        if (month && month !== 'All') {
          const monthNum = parseInt(String(month), 10);
          if (!isNaN(monthNum) && monthNum >= 1 && monthNum <= 12) {
            const startOfMonth = new Date(Date.UTC(yearNum, monthNum - 1, 1));
            const endOfMonth = new Date(Date.UTC(yearNum, monthNum, 0, 23, 59, 59, 999));
            filter.createdAt = { $gte: startOfMonth, $lte: endOfMonth };
          }
        } else {
          filter.createdAt = { $gte: startOfYear, $lte: endOfYear };
        }
      }
    }

    const records = await MedicalRecord.find(filter).sort({ effectiveDate: -1, createdAt: -1 });

    res.json({
      success: true,
      count: records.length,
      data: records,
    });
  } catch (error: any) {
    console.error('Error fetching medical records:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch medical records.' },
    });
  }
});

/**
 * GET /api/records/:id
 */
router.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.uid;
    const record = await MedicalRecord.findOne({ _id: req.params.id, userId });

    if (!record) {
      res.status(404).json({
        success: false,
        error: { message: 'Medical record not found or unauthorized.' },
      });
      return;
    }

    res.json({
      success: true,
      data: record,
    });
  } catch (error: any) {
    console.error('Error fetching record by id:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch record details.' },
    });
  }
});

/**
 * PUT /api/records/:id
 */
router.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.uid;
    const {
      patientName,
      relationship,
      documentType,
      doctorName,
      doctorSpecialty,
      clinicLocation,
      visitDate,
      prescriptionDate,
      category,
      medicinesOrNotes,
      imageRef,
      medicines,
      testName,
      labName,
      testsOrdered,
      followUpDate,
      testResults,
    } = req.body;

    // Note: unlike POST, PUT does not reject documentType === 'visit' — the frontend always
    // echoes back a record's existing documentType on save, so rejecting here would block
    // editing/re-saving any straggler pre-migration visit record. New visit records are
    // already prevented at creation time (see the POST / handler above).

    const updateFields: any = {};
    if (patientName !== undefined) updateFields.patientName = String(patientName).trim();
    if (relationship !== undefined) updateFields.relationship = relationship;
    if (documentType !== undefined) updateFields.documentType = documentType;
    if (doctorName !== undefined) updateFields.doctorName = String(doctorName).trim();
    if (doctorSpecialty !== undefined) updateFields.doctorSpecialty = String(doctorSpecialty).trim();
    if (clinicLocation !== undefined) updateFields.clinicLocation = String(clinicLocation).trim();
    if (visitDate !== undefined) updateFields.visitDate = visitDate ? new Date(visitDate) : null;
    if (prescriptionDate !== undefined) updateFields.prescriptionDate = prescriptionDate ? new Date(prescriptionDate) : null;
    if (visitDate !== undefined || prescriptionDate !== undefined) {
      updateFields.effectiveDate = computeEffectiveDate(visitDate, prescriptionDate);
    }
    if (category !== undefined) updateFields.category = String(category).trim();
    if (medicinesOrNotes !== undefined) updateFields.medicinesOrNotes = String(medicinesOrNotes).trim();
    if (imageRef !== undefined) updateFields.imageRef = imageRef;
    if (medicines !== undefined) updateFields.medicines = Array.isArray(medicines) ? medicines : [];

    if (testName !== undefined) updateFields.testName = String(testName).trim();
    if (labName !== undefined) updateFields.labName = String(labName).trim();
    if (testsOrdered !== undefined) updateFields.testsOrdered = String(testsOrdered).trim();
    if (followUpDate !== undefined) updateFields.followUpDate = followUpDate ? new Date(followUpDate) : null;
    if (testResults !== undefined) updateFields.testResults = Array.isArray(testResults) ? testResults : [];

    const before = imageRef === undefined ? null : await MedicalRecord.findOne({ _id: req.params.id, userId }).select('imageRef').lean();
    const record = await MedicalRecord.findOneAndUpdate(
      { _id: req.params.id, userId },
      { $set: updateFields },
      { new: true, runValidators: true }
    );

    if (!record) {
      res.status(404).json({
        success: false,
        error: { message: 'Medical record not found or unauthorized.' },
      });
      return;
    }

    if (before?.imageRef?.url && before.imageRef.url !== record.imageRef?.url) await cleanUpPhoto(userId, before.imageRef);

    res.json({
      success: true,
      data: record,
    });
  } catch (error: any) {
    console.error('Error updating medical record:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to update medical record.' },
    });
  }
});

/**
 * DELETE /api/records/:id
 */
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.uid;
    const record = await MedicalRecord.findOneAndDelete({ _id: req.params.id, userId });

    if (!record) {
      res.status(404).json({
        success: false,
        error: { message: 'Medical record not found or unauthorized.' },
      });
      return;
    }

    await cleanUpPhoto(userId, record.imageRef);

    res.json({
      success: true,
      message: 'Medical record deleted successfully.',
    });
  } catch (error: any) {
    console.error('Error deleting medical record:', error.message || error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to delete medical record.' },
    });
  }
});

export default router;
