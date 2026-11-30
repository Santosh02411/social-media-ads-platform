import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { bodyOf, validateJson } from '../middleware/validate';
import { rateLimit } from '../middleware/rateLimit';
import { adCopySchema } from '../validation/schemas';
import { AiError, aiEnabled, DEFAULT_MODEL, generateAdCopy } from '../services/ai';
import { AppError } from '../utils/errors';
import { Log } from '../models/Log';

const ai = new Hono<AppEnv>();

ai.get('/status', (c) =>
  c.json({ enabled: aiEnabled(c.env), model: c.env.ANTHROPIC_MODEL || DEFAULT_MODEL }),
);

// Each call costs money: limit per user, not per IP
ai.post(
  '/ad-copy',
  rateLimit({ name: 'ai-copy', limit: 20, windowSeconds: 60 * 60, by: (c) => c.get('userId') }),
  validateJson(adCopySchema),
  async (c) => {
    try {
      const copy = await generateAdCopy(c.env, bodyOf(c, adCopySchema));
      await new Log(c.env.DB).info(
        'AI ad copy generated',
        { headlines: copy.headlines.length },
        c.get('userId'),
      );
      return c.json(copy);
    } catch (error) {
      // Translate the service's error into the API error shape (status + code)
      if (error instanceof AiError) throw new AppError(error.status, error.message, error.code);
      throw error;
    }
  },
);

export { ai as aiRoutes };
