-- Email verification: NULL until the user proves they control the address
ALTER TABLE users ADD COLUMN email_verified_at DATETIME;
