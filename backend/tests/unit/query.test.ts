import { describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/types';
import {
  Where,
  getBoundedInt,
  likePattern,
  paginationOf,
  parseEnumList,
  parseListQuery,
} from '../../src/utils/query';

const ctx = (query: Record<string, string> = {}) =>
  ({ req: { query: (k: string) => query[k] } }) as unknown as AppContext;

const options = {
  sortColumns: { created_at: 'c.created_at', title: 'c.title COLLATE NOCASE' },
  defaultSort: 'created_at',
};

describe('parseListQuery', () => {
  it('uses safe defaults', () => {
    expect(parseListQuery(ctx(), options)).toMatchObject({
      limit: 20,
      offset: 0,
      sort: 'created_at',
      order: 'desc',
      orderBy: 'c.created_at DESC',
    });
  });

  it('clamps limit to [1, max] and offset to >= 0, and tolerates garbage', () => {
    expect(parseListQuery(ctx({ limit: '9999' }), options).limit).toBe(100);
    expect(parseListQuery(ctx({ limit: '0' }), options).limit).toBe(1);
    expect(parseListQuery(ctx({ limit: '-5', offset: '-9' }), options)).toMatchObject({
      limit: 1,
      offset: 0,
    });
    expect(parseListQuery(ctx({ limit: 'abc', offset: 'x' }), options)).toMatchObject({
      limit: 20,
      offset: 0,
    });
  });

  it('only sorts by whitelisted columns, so ORDER BY can never contain user text', () => {
    expect(parseListQuery(ctx({ sort: 'title', order: 'asc' }), options).orderBy).toBe(
      'c.title COLLATE NOCASE ASC',
    );
    const attack = parseListQuery(ctx({ sort: 'created_at; DROP TABLE users', order: 'asc; --' }), options);
    expect(attack.sort).toBe('created_at');
    expect(attack.orderBy).toBe('c.created_at DESC');
    expect(parseListQuery(ctx({ sort: 'constructor' }), options).sort).toBe('created_at'); // prototype keys are not columns
  });
});

describe('list helpers', () => {
  it('paginationOf reports hasMore', () => {
    expect(paginationOf({ limit: 10, offset: 0 }, 25)).toEqual({
      limit: 10,
      offset: 0,
      total: 25,
      hasMore: true,
    });
    expect(paginationOf({ limit: 10, offset: 20 }, 25).hasMore).toBe(false);
  });

  it('parseEnumList keeps only allowed values', () => {
    expect(parseEnumList('draft, paused ,bogus,,active', ['draft', 'paused', 'active'] as const)).toEqual([
      'draft',
      'paused',
      'active',
    ]);
    expect(parseEnumList(undefined, ['a'] as const)).toEqual([]);
  });

  it('likePattern escapes wildcards so searches are literal', () => {
    expect(likePattern('100%')).toBe('%100\\%%');
    expect(likePattern('a_b')).toBe('%a\\_b%');
    expect(likePattern('back\\slash')).toBe('%back\\\\slash%');
  });

  it('Where joins clauses and keeps parameters in order', () => {
    const where = new Where('user_id = ?', 'u1').and('status = ?', 'draft').and('budget > ?', 5);
    expect(where.sql).toBe('user_id = ? AND status = ? AND budget > ?');
    expect(where.params).toEqual(['u1', 'draft', 5]);
  });

  it('getBoundedInt clamps and falls back', () => {
    const opts = { fallback: 3600, min: 60, max: 86400 };
    expect(getBoundedInt(ctx({ n: '5' }), 'n', opts)).toBe(60);
    expect(getBoundedInt(ctx({ n: '999999' }), 'n', opts)).toBe(86400);
    expect(getBoundedInt(ctx({ n: 'x' }), 'n', opts)).toBe(3600);
    expect(getBoundedInt(ctx(), 'n', opts)).toBe(3600);
  });
});
