import type { AppContext } from '../types';

export interface ListQuery {
  limit: number;
  offset: number;
  /** A safe `ORDER BY` fragment built only from the whitelist, never from user text. */
  orderBy: string;
  sort: string;
  order: 'asc' | 'desc';
}

export interface Pagination {
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

interface ListOptions {
  /** API sort key -> SQL column expression. Anything else falls back to `defaultSort`. */
  sortColumns: Record<string, string>;
  defaultSort: string;
  defaultOrder?: 'asc' | 'desc';
  defaultLimit?: number;
  maxLimit?: number;
}

const toInt = (raw: string | undefined) => {
  const n = parseInt(raw ?? '', 10);
  return Number.isNaN(n) ? undefined : n;
};

/** Parses ?limit&offset&sort&order with clamping and a whitelist for the sort column. */
export function parseListQuery(c: AppContext, options: ListOptions): ListQuery {
  const { sortColumns, defaultSort, defaultOrder = 'desc', defaultLimit = 20, maxLimit = 100 } = options;

  const limit = Math.min(Math.max(toInt(c.req.query('limit')) ?? defaultLimit, 1), maxLimit);
  const offset = Math.max(toInt(c.req.query('offset')) ?? 0, 0);

  const requested = c.req.query('sort') ?? '';
  const sort = Object.hasOwn(sortColumns, requested) ? requested : defaultSort;
  const requestedOrder = c.req.query('order')?.toLowerCase();
  const order = requestedOrder === 'asc' || requestedOrder === 'desc' ? requestedOrder : defaultOrder;

  return { limit, offset, sort, order, orderBy: `${sortColumns[sort]} ${order.toUpperCase()}` };
}

export const paginationOf = (query: Pick<ListQuery, 'limit' | 'offset'>, total: number): Pagination => ({
  limit: query.limit,
  offset: query.offset,
  total,
  hasMore: query.offset + query.limit < total,
});

/** Comma-separated query value restricted to an allowed set, e.g. ?status=draft,paused. */
export function parseEnumList<T extends string>(raw: string | undefined, allowed: readonly T[]): T[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is T => (allowed as readonly string[]).includes(s));
}

/** Escapes % and _ so user text is matched literally in `LIKE ? ESCAPE '\'`. */
export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** Builds `AND ...` clauses and their bind values for a list query. */
export class Where {
  private clauses: string[] = [];
  readonly params: (string | number)[] = [];

  constructor(base: string, ...params: (string | number)[]) {
    this.clauses.push(base);
    this.params.push(...params);
  }

  and(clause: string, ...params: (string | number)[]) {
    this.clauses.push(clause);
    this.params.push(...params);
    return this;
  }

  get sql() {
    return this.clauses.join(' AND ');
  }
}

/** Parses an integer query param within [min, max]. */
export function getBoundedInt(
  c: AppContext,
  name: string,
  { fallback, min, max }: { fallback: number; min: number; max: number },
): number {
  const raw = toInt(c.req.query(name));
  return raw === undefined ? fallback : Math.min(Math.max(raw, min), max);
}
