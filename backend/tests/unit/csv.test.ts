import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from '../../src/utils/csv';

describe('csvCell', () => {
  it.each([
    ['plain', 'plain'],
    ['has, comma', '"has, comma"'],
    ['has "quotes"', '"has ""quotes"""'],
    ['two\nlines', '"two\nlines"'],
    ['', ''],
  ])('%j -> %j', (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it('writes numbers as numbers (a negative number is not a formula) and empties null/undefined/NaN', () => {
    expect(csvCell(-5.25)).toBe('-5.25');
    expect(csvCell(0)).toBe('0');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe('');
  });

  it.each([
    '=1+1',
    '+SUM(A1:A9)',
    '-2+3',
    '@SUM(A1)',
    '\tcmd',
    '\rcmd',
    '=HYPERLINK("http://evil.example","x")',
  ])('neutralises the spreadsheet formula %j with a leading apostrophe', (input) => {
    const cell = csvCell(input);
    expect(cell.replace(/^"/, '').startsWith("'")).toBe(true);
  });

  it('leaves text that merely contains those characters alone', () => {
    expect(csvCell('a=b')).toBe('a=b');
    expect(csvCell('x-y')).toBe('x-y');
  });
});

describe('toCsv', () => {
  it('joins with CRLF, ends with a newline and keeps column counts', () => {
    expect(
      toCsv(
        ['a', 'b'],
        [
          [1, 'x'],
          [2, null],
        ],
      ),
    ).toBe('a,b\r\n1,x\r\n2,\r\n');
  });

  it('an empty table is just the header', () => {
    expect(toCsv(['a', 'b'], [])).toBe('a,b\r\n');
  });
});
