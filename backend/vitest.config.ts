import { defineConfig } from 'vitest/config';

// Unit tests cover pure logic (crypto, validation, adapters with a faked fetch, pagination ...).
// Anything that needs D1/KV/R2/queues is covered by the end-to-end suites in tests/*.mjs.
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // Adapters log progress with console.log; the tests assert behaviour, not log lines
    onConsoleLog: () => false,
  },
});
