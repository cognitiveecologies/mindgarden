import { google } from 'googleapis';
import * as googleAuth from './google.ts';
import { googleDocId, googleDocToMarkdown, IngestError, type ImportedText } from './docIngest.ts';

/** Reads a Google Doc by link through the connected Google account (the `documents` scope Settings already asks for) and converts it to markdown. */
export async function importGoogleDoc(linkOrId: string): Promise<ImportedText & { documentId: string }> {
  const documentId = googleDocId(linkOrId);
  if (!documentId) throw new IngestError('That doesn’t look like a Google Docs link — it should look like docs.google.com/document/d/…');
  const auth = googleAuth.getAuthClient();
  if (!auth) throw new IngestError('Connect Google in Settings first — the app reads Google Docs through the account you connect there.');
  try {
    const { data } = await google.docs({ version: 'v1', auth }).documents.get({ documentId });
    return { ...googleDocToMarkdown(data), documentId };
  } catch (err) {
    if (err instanceof IngestError) throw err;
    const code = (err as { code?: number }).code;
    if (code === 404 || code === 403) {
      throw new IngestError('Couldn’t open that Google Doc. It has to belong to, or be shared with, the Google account connected in Settings.');
    }
    throw new IngestError(`Google didn’t let the app read that document: ${(err as Error).message}`);
  }
}
