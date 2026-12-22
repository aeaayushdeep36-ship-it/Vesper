import { Router } from 'express';
import {
  isValidPostcardId,
  publishRateLimiter,
  readRateLimiter,
  sanitizeCaption,
  validateAndDecodeImageDataUrl,
  validateRecipe,
} from '../middleware/security.js';
import { getPostcardById, savePostcard } from '../storage/store.js';

export const postcardsRouter = Router();

postcardsRouter.post('/', publishRateLimiter, async (req, res) => {
  if (!req.is('application/json')) {
    res.status(415).json({ error: 'expected_application_json' });
    return;
  }

  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    res.status(400).json({ error: 'invalid_request_body' });
    return;
  }

  const payload = body as Record<string, unknown>;
  const imageValidation = validateAndDecodeImageDataUrl(payload.imageDataUrl);
  if (!imageValidation.ok) {
    res.status(imageValidation.status).json({ error: imageValidation.error });
    return;
  }

  const recipe = validateRecipe(payload.recipe);
  if (!recipe) {
    res.status(400).json({ error: 'invalid_recipe' });
    return;
  }

  const caption = sanitizeCaption(payload.caption);

  try {
    const record = await savePostcard({
      caption,
      mimeType: imageValidation.mimeType,
      imageDataUrl: imageValidation.imageDataUrl,
      recipe,
    });
    res.status(201).json({
      id: record.id,
      url: `/p/${record.id}`,
      postcard: record,
    });
  } catch (err) {
    console.error('[postcards] Failed to save postcard:', err);
    res.status(500).json({ error: 'storage_write_failed' });
  }
});

postcardsRouter.get('/:id', readRateLimiter, async (req, res) => {
  const { id } = req.params;
  if (typeof id !== 'string' || !isValidPostcardId(id)) {
    res.status(404).json({ error: 'postcard_not_found' });
    return;
  }

  try {
    const record = await getPostcardById(id);
    if (!record) {
      res.status(404).json({ error: 'postcard_not_found' });
      return;
    }

    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.json(record);
  } catch (err) {
    console.error('[postcards] Failed to read postcard:', err);
    res.status(500).json({ error: 'storage_read_failed' });
  }
});
