/**
 * Upload hardening: the browser-supplied MIME type is just a claim. We check the file's first bytes
 * ("magic numbers") against it, so a script or HTML page cannot be stored as `image/png`.
 */

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((byte, i) => bytes[offset + i] === byte);

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.slice(start, end));

export type DetectedKind = 'jpeg' | 'png' | 'gif' | 'mp4' | 'text';

/** What the bytes say the file is (or null when it is none of the types we accept). */
export function detectKind(head: Uint8Array): DetectedKind | null {
  if (head.length >= 3 && startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (head.length >= 8 && startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (head.length >= 6 && (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a')) return 'gif';
  // MP4 and QuickTime (MOV) both start with a box of size + "ftyp"
  if (head.length >= 12 && ascii(head, 4, 8) === 'ftyp') return 'mp4';
  return isPlainText(head) ? 'text' : null;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

function decodesAsUtf8(bytes: Uint8Array): boolean {
  try {
    strictUtf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Plain text: valid UTF-8 with no NUL or control bytes (other than tab/newline/carriage return). */
function isPlainText(head: Uint8Array): boolean {
  if (head.length === 0) return false;
  for (const byte of head) {
    if (byte === 0 || (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13)) return false;
  }
  if (decodesAsUtf8(head)) return true;
  // A long head may have been cut in the middle of a multi-byte character; tolerate that, nothing else
  return head.length >= 512 && decodesAsUtf8(head.slice(0, head.length - 3));
}

const ALLOWED: Record<string, DetectedKind[]> = {
  'image/jpeg': ['jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'video/mp4': ['mp4'],
  'video/quicktime': ['mp4'],
  'text/plain': ['text'],
};

export const ACCEPTED_TYPES = Object.keys(ALLOWED);

/** True when the claimed MIME type is one we accept AND the bytes really are that kind of file. */
export function signatureMatches(claimedType: string, head: Uint8Array): boolean {
  const detected = detectKind(head);
  return detected !== null && (ALLOWED[claimedType]?.includes(detected) ?? false);
}

/**
 * A safe storage/display name: no path parts, control characters or odd symbols, bounded length,
 * extension kept. Never empty.
 */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^\p{L}\p{N}._ -]/gu, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+/, '')
    .trim();
  const limited =
    cleaned.length > 100
      ? `${cleaned.slice(0, 90)}${cleaned.slice(cleaned.lastIndexOf('.')).slice(0, 10)}`
      : cleaned;
  return limited || 'file';
}
