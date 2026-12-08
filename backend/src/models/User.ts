import bcrypt from 'bcryptjs';
import type { PublicUser, UserRow } from '../types';
import { conflict } from '../utils/errors';

// Work factor for new password hashes. Existing hashes made with a lower
// cost are transparently upgraded the next time that user logs in.
export const BCRYPT_COST = 12;

// Valid bcrypt hash of a random string. Compared against when the email is
// unknown so "no such user" and "wrong password" take the same time.
export const DUMMY_HASH = '$2a$12$CNGOpELVL5ErRHCllafnfuacz1jl9pBy4afgYtDnptNLUkEktVvXG';

const PUBLIC_COLUMNS = 'id, email, name, email_verified_at, created_at, updated_at';
const HASH_COLUMNS = 'id, email, password_hash, name, email_verified_at, created_at, updated_at';

export class User {
  constructor(private readonly db: D1Database) {}

  async create(input: {
    email: string;
    password: string;
    name?: string;
  }): Promise<Pick<PublicUser, 'id' | 'email' | 'name'>> {
    const userId = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    const name = input.name || null;

    try {
      await this.db
        .prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)')
        .bind(userId, input.email, passwordHash, name)
        .run();
      return { id: userId, email: input.email, name };
    } catch (error) {
      if (String((error as Error).message).includes('UNIQUE constraint failed'))
        throw conflict('Email already exists');
      throw error;
    }
  }

  // Case-insensitive so accounts created before emails were normalised still match.
  findByEmail(email: string): Promise<UserRow | null> {
    return this.db
      .prepare(`SELECT ${HASH_COLUMNS} FROM users WHERE lower(email) = lower(?)`)
      .bind(email)
      .first<UserRow>();
  }

  findById(userId: string): Promise<PublicUser | null> {
    return this.db
      .prepare(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = ?`)
      .bind(userId)
      .first<PublicUser>();
  }

  /** Verifies a password; upgrades the stored hash if it uses an older cost. */
  async verifyPassword(user: UserRow, password: string): Promise<boolean> {
    const valid = await bcrypt.compare(password, user.password_hash);

    if (valid && bcrypt.getRounds(user.password_hash) < BCRYPT_COST) {
      const upgraded = await bcrypt.hash(password, BCRYPT_COST);
      await this.db
        .prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .bind(upgraded, user.id)
        .run();
    }

    return valid;
  }

  async update(userId: string, { name }: { name?: string | null }): Promise<PublicUser | null> {
    await this.db
      .prepare('UPDATE users SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(name ?? null, userId)
      .run();
    return this.findById(userId);
  }

  findByIdWithHash(userId: string): Promise<UserRow | null> {
    return this.db.prepare(`SELECT ${HASH_COLUMNS} FROM users WHERE id = ?`).bind(userId).first<UserRow>();
  }

  async setPassword(userId: string, newPassword: string): Promise<void> {
    const hash = await bcrypt.hash(newPassword, BCRYPT_COST);
    await this.db
      .prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(hash, userId)
      .run();
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.db
      .prepare(
        'UPDATE users SET email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ?',
      )
      .bind(userId)
      .run();
  }

  async delete(userId: string): Promise<void> {
    await this.db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
  }
}
