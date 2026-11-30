import { extractText } from 'unpdf';

/** The text layer of a PDF, or '' when it has none or can't be read. */
export async function pdfToText(bytes: Uint8Array): Promise<string> {
  try {
    const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
    return text.replace(/[ \t]+\n/g, '\n').trim();
  } catch {
    return '';
  }
}
