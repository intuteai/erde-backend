const express = require('express');
const db = require('../config/postgres');
const authenticateToken = require('../middleware/auth');
const checkPermission = require('../middleware/checkPermission');
const logger = require('../utils/logger');

const router = express.Router();

/**
 * Same ownership-check pattern as routes/vehicle.js's checkVehicleAccess —
 * admins always pass, customers are restricted to vehicles under their
 * own user_id. Without this, any authenticated user with 'analytics' read
 * permission (which customers legitimately have, for their own vehicles)
 * could view any OTHER customer's motor data just by changing :id.
 */
const checkVehicleAccess = async (vehicleId, userId, isCustomer) => {
  const result = await db.query(
    `
    SELECT EXISTS(
      SELECT 1
      FROM vehicle_master vm
      JOIN customer_master cm ON vm.customer_id = cm.customer_id
      WHERE vm.vehicle_master_id = $1
        AND ($2::int IS NULL OR cm.user_id = $2)
    ) AS allowed
    `,
    [vehicleId, isCustomer ? userId : null]
  );
  return result.rows[0]?.allowed === true;
};

/**
 * GET /api/motor/analytics/:id
 *
 * Supported modes (priority order):
 * 1) ?date=YYYY-MM-DD              → single day
 * 2) ?from=YYYY-MM-DD&to=YYYY-MM-DD → date range
 * 3) ?days=30 (default)            → last N days
 *
 * NOTE:
 * - ORDER BY day DESC is preserved
 * - data[0] is always the latest day
 */
router.get(
  '/analytics/:id',
  authenticateToken,
  checkPermission('analytics', 'read'),
  async (req, res) => {
    const { id } = req.params;
    const { date, from, to, days } = req.query;

    const vehicleId = parseInt(id, 10);
    if (!Number.isFinite(vehicleId) || vehicleId <= 0) {
      return res.status(400).json({ error: 'Invalid vehicle ID' });
    }

    try {
      const isCustomer = req.user.role === 'customer';
      const allowed = await checkVehicleAccess(vehicleId, req.user.user_id, isCustomer);
      if (!allowed) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      let whereClause = `vehicle_master_id = $1`;
      const values = [vehicleId];
      let idx = 2;

      /* ===== SINGLE DATE ===== */
      if (date) {
        whereClause += ` AND day = $${idx}`;
        values.push(date);
      }

      /* ===== DATE RANGE ===== */
      else if (from && to) {
        whereClause += ` AND day BETWEEN $${idx} AND $${idx + 1}`;
        values.push(from, to);
      }

      /* ===== DEFAULT: LAST N DAYS ===== */
      else {
        const safeDays = Number.isInteger(Number(days)) ? Number(days) : 30;
        whereClause += ` AND day >= CURRENT_DATE - ($${idx} * INTERVAL '1 day')`;
        values.push(safeDays);
      }

      const result = await db.query(
        `
        SELECT
          day,

          /* ===== DAILY PEAKS ===== */
          max_op_power_kw,
          max_op_torque_nm,
          max_op_current_a,
          max_motor_temp_c,
          max_motor_speed_rpm,              -- ✅ NEW

          /* ===== LAST TRIP PEAKS ===== */
          max_op_power_last_trip,
          max_op_torque_last_trip,
          max_op_current_last_trip,
          max_motor_temp_last_trip,
          max_motor_speed_last_trip_rpm     -- ✅ NEW

        FROM motor_analytics_daily
        WHERE ${whereClause}
        ORDER BY day DESC
        `,
        values
      );

      res.json(result.rows);
    } catch (err) {
      logger.error(`GET /motor/analytics/${id} failed`, {
        message: err.message,
        stack: err.stack,
      });
      res.status(500).json({ error: 'Server error' });
    }
  }
);

/**
 * GET /api/motor/analytics/:id/hourly?date=YYYY-MM-DD
 *
 * Hour-by-hour breakdown for ONE calendar day, queried directly from
 * live_values_clean — live_values with out-of-range readings shown as NULL —
 * (not the daily rollup table — a single day's worth of rows
 * for one vehicle is small, and idx_live(vehicle_master_id, recorded_at)
 * covers this filter directly). Lets the UI show a real trend across a
 * past day instead of a single summary bar.
 */
router.get(
  '/analytics/:id/hourly',
  authenticateToken,
  checkPermission('analytics', 'read'),
  async (req, res) => {
    const { id } = req.params;
    const { date } = req.query;

    const vehicleId = parseInt(id, 10);
    if (!Number.isFinite(vehicleId) || vehicleId <= 0) {
      return res.status(400).json({ error: 'Invalid vehicle ID' });
    }
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'date param required (YYYY-MM-DD)' });
    }

    try {
      const isCustomer = req.user.role === 'customer';
      const allowed = await checkVehicleAccess(vehicleId, req.user.user_id, isCustomer);
      if (!allowed) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const result = await db.query(
        `
        SELECT
          EXTRACT(HOUR FROM recorded_at)::int AS hour,

          MAX(
            CASE
              WHEN motor_torque_value IS NOT NULL AND motor_speed_rpm IS NOT NULL
              THEN (ABS(motor_torque_value) * motor_speed_rpm * 2 * pi()) / (60 * 1000)
            END
          )                             AS max_op_power_kw,
          MAX(ABS(motor_torque_value))   AS max_op_torque_nm,
          MAX(ABS(motor_ac_current_a))   AS max_op_current_a,
          MAX(motor_temp_c)              AS max_motor_temp_c,
          MAX(motor_speed_rpm)           AS max_motor_speed_rpm

        FROM live_values_clean   -- implausible readings already NULL (see docs/migrations/2026-12-10-*)
        WHERE vehicle_master_id = $1
          AND recorded_at >= $2::date
          AND recorded_at <  $2::date + INTERVAL '1 day'
        GROUP BY EXTRACT(HOUR FROM recorded_at)
        ORDER BY hour
        `,
        [vehicleId, date]
      );

      res.json(result.rows);
    } catch (err) {
      logger.error(`GET /motor/analytics/${id}/hourly failed`, {
        message: err.message,
        stack: err.stack,
      });
      res.status(500).json({ error: 'Server error' });
    }
  }
);

module.exports = router;
