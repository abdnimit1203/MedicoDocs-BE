# MedicoDocs: backend API

The API behind [MedicoDocs](https://medicodocs-ab.vercel.app), a free app that keeps a family's prescriptions and lab reports typed out, searchable and ready for the next doctor. The website is in [MedicoDocs-FE](https://github.com/abdnimit1203/MedicoDocs-FE).

Built with Express, TypeScript, MongoDB (Mongoose), Firebase Admin, ImageKit and Google Gemini (`@google/genai`).

## What it does

- **Sign-in:** checks the Firebase token on every protected route. People only reach their own records.
- **Reading photos:** Gemini turns a photo of a prescription or lab report into typed medicines or results. Nothing is saved until the person has checked it.
- **AI chat:** answers questions from the person's own records, streams the answer and names the record it came from. Saved patient names are replaced with codes before anything goes to Google. If one model is busy, another takes over.
- **Own AI key:** people can save their own Gemini key. It is encrypted with AES-256-GCM, tied to their account, and never sent back to a browser. Without one they share the server's key, up to a daily limit.
- **Medicine lookup:** matches brand names to their generic name from a bundled open list (`src/data`, MIT licence).
- **Photos:** stored in ImageKit under `/medicodocs/user_<id>`. Deleting a record, or replacing its photo, deletes the file too. A photo can also be deleted while its typed text stays.
- **Admin:** usage and space per person, messages they answer with yes or no, AI limits, and blocking. The admin sees how much people use, never what is in their records.

## Run it

```bash
npm install
cp .env.example .env   # then fill it in
npm run dev            # http://localhost:5000
npm test
npm run build
```

## Environment variables

| Name | Needed | What it is |
|---|---|---|
| `MONGO_URI` | Yes | MongoDB connection string |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Yes | Firebase service account |
| `IMAGEKIT_PUBLIC_KEY`, `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT` | Yes | Photo storage |
| `GEMINI_API_KEY` | Yes | The shared AI key |
| `KEY_ENCRYPTION_SECRET` | Yes | Random text, 32 characters or more. Encrypts the AI keys people save, and decides the admin page's address. Use the same value everywhere that shares a database, and never change it: saved keys would become unreadable. |
| `ADMIN_EMAILS` | For the admin page | Sign-in emails of the admins, separated by commas |
| `SHARED_AI_DAILY_LIMIT` | No (30) | Shared AI requests per person per day |
| `DAILY_UPLOAD_LIMIT` | No (100) | Photo uploads per person per day |
| `CORS_ORIGIN`, `PORT` | No | Website address and local port |

Make a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

## The admin page

It has no fixed address. An admin signs in to the website as usual and finds the link in Settings. The address only keeps the page out of sight: every admin request is also checked against `ADMIN_EMAILS`, and the email must be verified.

## Main endpoints

All need a Firebase token.

| Method | Path | What it does |
|---|---|---|
| `POST` | `/api/auth/sync` | Save the signed-in person |
| `GET` `POST` | `/api/records` | List or add records |
| `GET` `PUT` `DELETE` | `/api/records/:id` | One record |
| `POST` | `/api/records/upload-image` | Upload a photo |
| `DELETE` | `/api/records/photos` | Delete photos, keep the typed text |
| `POST` | `/api/records/analyze-prescription`, `/analyze-test-report` | Read a photo |
| `POST` | `/api/assistant/stream` | AI chat, one JSON object per line |
| `POST` | `/api/medicines/lookup` | Generic names for brand names |
| `GET` | `/api/settings/ai` | Key status and today's use |
| `PUT` `DELETE` | `/api/settings/ai-key` | Save or remove an own key |
| `GET` | `/api/account/storage` | Space taken by photos |
| `POST` | `/api/account/notice/answer` | Answer an admin's message |
| | `/api/admin/*` | Admins only |

## Deploy

On Vercel, set the variables above, then deploy this API before the website.

`src/scripts/migrateVisitRecords.ts` is a one-off script for old "visit" records. It only reports unless you pass `--commit`.

## Author

[Abdullah Ibne Ali](https://abdullah-ibne-ali.vercel.app), [@abdnimit1203](https://github.com/abdnimit1203)
