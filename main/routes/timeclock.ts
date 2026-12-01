/** Staff timeclock, attendance logs, and hourly payroll API routes. */
import { Router, Request, Response } from 'express';
import { asyncHandler } from '../middleware/async-handler';
import { authRateLimit } from '../middleware/security';
import { hasPermission, requireAnyPermission, requirePermission } from '../services/authorization';
import {
  TimeclockServiceError,
  createManualAttendanceLog,
  createPayrollPayment,
  exportPayrollCsv,
  getPayrollSummary,
  listAttendanceLogs,
  listPayrollPayments,
  listTimeclockStaff,
  punchWithPin,
  resolveStoreTimeclockContext,
  updateAttendanceLog,
  voidAttendanceLog,
  voidPayrollPayment,
} from '../services/staff-attendance';

const router = Router();

function sendTimeclockError(res: Response, error: unknown): Response {
  if (error instanceof TimeclockServiceError) {
    return res.status(error.statusCode).json({
      error: error.message,
      code: error.code,
      ...(error.extra ?? {}),
    });
  }
  res.locals.postHogError = error;
  console.error('[API] Timeclock error:', error);
  return res.status(500).json({ error: 'Internal server error' });
}

router.get(
  '/context',
  requireAnyPermission('staff.timeclock.use', 'staff.payroll.view', 'staff.payroll.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(resolveStoreTimeclockContext());
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

router.get('/staff', requirePermission('staff.timeclock.use'), (_req: Request, res: Response) => {
  try {
    res.json({ staff: listTimeclockStaff() });
  } catch (error) {
    sendTimeclockError(res, error);
  }
});

router.post(
  '/punch',
  requirePermission('staff.timeclock.use'),
  authRateLimit({ max: 600 }),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const actorUserId = String((req as any).user?.userId || '');
      const includePay = hasPermission(actorUserId, 'staff.payroll.view');
      const result = await punchWithPin({
        userId: req.body?.user_id,
        pin: req.body?.pin,
        action: req.body?.action,
        notes: req.body?.notes,
        actorUserId,
        ip: req.ip || req.socket.remoteAddress || 'unknown',
        includePay,
      });
      res.status(result.action === 'clock_in' ? 201 : 200).json(result);
    } catch (error) {
      sendTimeclockError(res, error);
    }
  }),
);

router.get('/logs', requirePermission('staff.payroll.view'), (req: Request, res: Response) => {
  try {
    const result = listAttendanceLogs({
      from: req.query.from,
      to: req.query.to,
      userId: req.query.user_id,
      status: req.query.status,
      lateOnly: req.query.late_only,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    res.json(result);
  } catch (error) {
    sendTimeclockError(res, error);
  }
});

router.post(
  '/logs/manual',
  requirePermission('staff.payroll.manage'),
  (req: Request, res: Response) => {
    try {
      const actorUserId = String((req as any).user?.userId || '');
      const entry = createManualAttendanceLog({
        userId: req.body?.user_id,
        clockInAt: req.body?.clock_in_at,
        clockOutAt: req.body?.clock_out_at,
        localClockIn: req.body?.local_clock_in,
        localClockOut: req.body?.local_clock_out,
        notes: req.body?.notes,
        actorUserId,
      });
      res.status(201).json({ entry });
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

router.put('/logs/:id', requirePermission('staff.payroll.manage'), (req: Request, res: Response) => {
  try {
    const actorUserId = String((req as any).user?.userId || '');
    const entry = updateAttendanceLog(String(req.params.id), {
      clockInAt: req.body?.clock_in_at,
      clockOutAt: req.body?.clock_out_at,
      localClockIn: req.body?.local_clock_in,
      localClockOut: req.body?.local_clock_out,
      hourlyRate: req.body?.hourly_rate,
      notes: req.body?.notes,
      actorUserId,
    });
    res.json({ entry });
  } catch (error) {
    sendTimeclockError(res, error);
  }
});

router.post(
  '/logs/:id/void',
  requirePermission('staff.payroll.manage'),
  (req: Request, res: Response) => {
    try {
      const actorUserId = String((req as any).user?.userId || '');
      const entry = voidAttendanceLog(String(req.params.id), req.body?.reason, actorUserId);
      res.json({ entry });
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

router.get('/payroll', requirePermission('staff.payroll.view'), (req: Request, res: Response) => {
  try {
    res.json(
      getPayrollSummary({
        from: req.query.from,
        to: req.query.to,
        userId: req.query.user_id,
      }),
    );
  } catch (error) {
    sendTimeclockError(res, error);
  }
});

router.get(
  '/payroll/export',
  requirePermission('staff.payroll.view'),
  (req: Request, res: Response) => {
    try {
      const { filename, csv } = exportPayrollCsv({
        from: req.query.from,
        to: req.query.to,
        userId: req.query.user_id,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

router.get(
  '/payroll/payments',
  requirePermission('staff.payroll.view'),
  (req: Request, res: Response) => {
    try {
      const payments = listPayrollPayments({
        from: req.query.from,
        to: req.query.to,
        userId: req.query.user_id,
        status: req.query.status,
      });
      res.json({ payments });
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

router.post(
  '/payroll/payments',
  requirePermission('staff.payroll.manage'),
  (req: Request, res: Response) => {
    try {
      const actorUserId = String((req as any).user?.userId || '');
      const payment = createPayrollPayment({
        userId: req.body?.user_id,
        periodStart: req.body?.period_start,
        periodEnd: req.body?.period_end,
        basePay: req.body?.base_pay,
        bonusAmount: req.body?.bonus_amount,
        deductionAmount: req.body?.deduction_amount,
        paymentMethod: req.body?.payment_method,
        notes: req.body?.notes,
        actorUserId,
      });
      res.status(201).json({ payment });
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

router.post(
  '/payroll/payments/:id/void',
  requirePermission('staff.payroll.manage'),
  (req: Request, res: Response) => {
    try {
      const actorUserId = String((req as any).user?.userId || '');
      const payment = voidPayrollPayment(String(req.params.id), req.body?.reason, actorUserId);
      res.json({ payment });
    } catch (error) {
      sendTimeclockError(res, error);
    }
  },
);

export const timeclockRoutes = router;
