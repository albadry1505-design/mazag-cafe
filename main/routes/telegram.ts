import { Router, Request, Response } from 'express';
import { requirePermission } from '../services/authorization';
import { telegramAlerts } from '../services/telegram';
import { asyncHandler } from '../middleware/async-handler';
import { getHttpRequestSignal } from '../shutdown';

const router = Router();

router.get('/status', requirePermission('settings.manage'), (_req: Request, res: Response) => {
  try {
    res.json(telegramAlerts.getStatus());
  } catch (error) {
    console.error('[API] Failed to read Telegram alerts status:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/config', requirePermission('settings.manage'), (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const status = telegramAlerts.updateConfig({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      bot_token: typeof body.bot_token === 'string' ? body.bot_token : undefined,
      clear_bot_token: body.clear_bot_token === true ? true : undefined,
      admin_chat_id: typeof body.admin_chat_id === 'string' ? body.admin_chat_id : undefined,
    });
    res.json(status);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid Telegram alert settings';
    res.status(400).json({ error: message });
  }
});

router.post(
  '/test',
  requirePermission('settings.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await telegramAlerts.testNotification(getHttpRequestSignal(req));
      res.json(result);
    } catch (error) {
      const errObj = error as { code?: string; statusCode?: number; message?: string };
      const status =
        errObj?.code === 'offline_mode' ? 503 : errObj?.statusCode === 400 ? 400 : 502;
      res.status(status).json({
        error: errObj?.message || 'Telegram test notification failed',
      });
    }
  }),
);

router.post(
  '/flush',
  requirePermission('settings.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const status = await telegramAlerts.flushNow(getHttpRequestSignal(req));
      res.json(status);
    } catch (error) {
      const errObj = error as { code?: string; statusCode?: number; message?: string };
      const status =
        errObj?.code === 'offline_mode' ? 503 : errObj?.statusCode === 400 ? 400 : 502;
      res.status(status).json({
        error: errObj?.message || 'Telegram outbox flush failed',
      });
    }
  }),
);

export const telegramRoutes = router;
