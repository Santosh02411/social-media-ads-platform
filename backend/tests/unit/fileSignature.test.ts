import { describe, expect, it } from 'vitest';
import {
  ACCEPTED_TYPES,
  detectKind,
  sanitizeFilename,
  signatureMatches,
} from '../../src/utils/fileSignature';

const bytes = (...values: (number | string)[]) =>
  new Uint8Array(values.flatMap((v) => (typeof v === 'number' ? [v] : [...new TextEncoder().encode(v)])));

const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 'JFIF');
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const GIF = bytes('GIF89a', 1, 0, 1, 0);
const MP4 = bytes(0, 0, 0, 24, 'ftypmp42', 0, 0, 0, 0);
const MOV = bytes(0, 0, 0, 20, 'ftypqt  ', 0, 0, 0, 0);

describe('file signature detection', () => {
  it.each([
    ['jpeg', JPEG],
    ['png', PNG],
    ['gif', GIF],
    ['mp4', MP4],
    ['mp4', MOV],
    ['text', bytes('Hello, world!\nSecond line\t✓')],
  ])('recognises %s', (kind, data) => {
    expect(detectKind(data)).toBe(kind);
  });

  it.each([
    [
      'HTML page is still "text": the label decides whether that is acceptable',
      bytes('<html><script>1</script></html>'),
      'text',
    ],
    ['an executable (MZ header with NUL bytes)', bytes('MZ', 0, 0, 3, 0), null],
    ['an empty file', bytes(), null],
    ['random binary', bytes(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), null],
    ['invalid UTF-8', bytes(0xc3, 0x28, 0x41), null],
  ])('%s', (_label, data, expected) => {
    expect(detectKind(data)).toBe(expected);
  });
});

describe('signatureMatches: the label must agree with the bytes', () => {
  it('accepts honest uploads', () => {
    expect(signatureMatches('image/jpeg', JPEG)).toBe(true);
    expect(signatureMatches('image/png', PNG)).toBe(true);
    expect(signatureMatches('image/gif', GIF)).toBe(true);
    expect(signatureMatches('video/mp4', MP4)).toBe(true);
    expect(signatureMatches('video/quicktime', MOV)).toBe(true);
    expect(signatureMatches('text/plain', bytes('just notes'))).toBe(true);
  });

  it('rejects a label that does not match the content', () => {
    expect(signatureMatches('image/png', bytes('<html><script>alert(1)</script></html>'))).toBe(false);
    expect(signatureMatches('image/png', JPEG)).toBe(false);
    expect(signatureMatches('video/mp4', PNG)).toBe(false);
    expect(signatureMatches('image/gif', MP4)).toBe(false);
    expect(signatureMatches('text/plain', PNG)).toBe(false);
  });

  it('rejects types we do not accept at all, even with a plausible body', () => {
    expect(signatureMatches('image/svg+xml', bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(
      false,
    );
    expect(signatureMatches('text/html', bytes('<html></html>'))).toBe(false);
    expect(ACCEPTED_TYPES).not.toContain('image/svg+xml');
  });
});

describe('sanitizeFilename', () => {
  it.each([
    ['photo.png', 'photo.png'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\hero.png', 'hero.png'],
    ['my file (1).png', 'my file _1_.png'],
    ['a<b>c"d.png', 'a_b_c_d.png'],
    ['..hidden...name.png', 'hidden.name.png'],
    ['tab\there\u0000.png', 'tabhere.png'],
    ['', 'file'],
    ['///', 'file'],
    ['café-déjà.png', 'café-déjà.png'],
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it('bounds the length but keeps the extension', () => {
    const result = sanitizeFilename(`${'x'.repeat(300)}.mp4`);
    expect(result.length).toBeLessThanOrEqual(100);
    expect(result.endsWith('.mp4')).toBe(true);
  });
});
