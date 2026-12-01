import { Router, Request, Response } from 'express';
import { requirePermission } from '../services/authorization';
import { supabaseSync } from '../services/supabase-sync';
import { asyncHandler } from '../middleware/async-handler';
import { getHttpRequestSignal } from '../shutdown';

const router = Router();

router.get('/status', requirePermission('cloud.manage'), (_req: Request, res: Response) => {
  try {
    res.json(supabaseSync.getStatus());
  } catch (error) {
    console.error('[API] Failed to read Supabase sync status:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/config', requirePermission('cloud.manage'), (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const status = supabaseSync.updateConfig({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      supabase_url: typeof body.supabase_url === 'string' ? body.supabase_url : undefined,
      store_id: typeof body.store_id === 'string' ? body.store_id : undefined,
      sync_token: typeof body.sync_token === 'string' ? body.sync_token : undefined,
    });
    res.json(status);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid Supabase sync settings';
    res.status(400).json({ error: message });
  }
});

router.post(
  '/test',
  requirePermission('cloud.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await supabaseSync.testConnection(getHttpRequestSignal(req));
      res.json(result);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const status = code === 'offline_mode' ? 503 : 502;
      res.status(status).json({
        error: error instanceof Error ? error.message : 'Supabase connection test failed',
      });
    }
  }),
);

router.post(
  '/sync-now',
  requirePermission('cloud.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const status = await supabaseSync.syncNow(getHttpRequestSignal(req));
      res.json(status);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const status = code === 'offline_mode' ? 503 : 502;
      res.status(status).json({
        error: error instanceof Error ? error.message : 'Supabase sync failed',
      });
    }
  }),
);

router.post(
  '/backfill',
  requirePermission('cloud.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const status = await supabaseSync.triggerBackfill(getHttpRequestSignal(req));
      res.json(status);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const status = code === 'offline_mode' ? 503 : 502;
      res.status(status).json({
        error: error instanceof Error ? error.message : 'Supabase backfill failed',
      });
    }
  }),
);

export const supabaseSyncRoutes = router;
