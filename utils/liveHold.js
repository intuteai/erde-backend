// utils/liveHold.js
//
// "Hold last valid value" for live displays (Live View, live stream, Live Charts).
//
// Rows come from live_values_clean (docs/migrations/2026-12-10-analytics-rollup-sanity.sql),
// where any reading outside the engineering ranges — or a lost-frame value — is already NULL.
// A NULL there would otherwise flash "–" on screen or break a chart line every time one CAN
// frame is corrupted. Instead:
//   * a short run of bad frames  → the last valid value is shown (frames arrive every ~2 s,
//                                  so this is invisible);
//   * bad for longer than HOLD_MS → NULL ("–" / a gap in the chart). Holding a value forever
//                                  would show a frozen number as if it were live, which could
//                                  hide a real problem (e.g. a motor heating up).
//
// Raw data is never changed: live_values and downloads/exports are untouched.

const HOLD_MS = 60 * 1000;

// Columns that live_values_clean range-checks (the engineering team's 34 parameters, plus the
// lost-frame rules). Keep in step with the view.
const HELD_COLUMNS = [
  'avg_temp_c', 'max_temp_c', 'min_temp_c',
  'avg_voltage_v', 'max_voltage_v', 'min_voltage_v',
  'battery_current_a', 'remaining_ah', 'soc_percent', 'stack_voltage_v',
  'string_voltage_1_v', 'string_voltage_2_v', 'string_voltage_3_v',
  'string_voltage_4_v', 'string_voltage_5_v', 'string_voltage_6_v',
  'dc_side_voltage_v', 'mcu_temp_c',
  'motor_ac_current_a', 'motor_speed_rpm', 'motor_temp_c', 'motor_torque_value',
  'dcdc_input_current_a', 'dcdc_input_voltage_v', 'dcdc_max_temp_c',
  'dcdc_output_current_a', 'dcdc_output_voltage_v',
  'dcdc_pri_a_mosfet_temp_c', 'dcdc_pri_c_mosfet_temp_c',
  'dcdc_sec_hs_mosfet_temp_c', 'dcdc_sec_ls_mosfet_temp_c',
  'btms_demand_power_kw', 'btms_inlet_temp_c', 'btms_outlet_temp_c', 'bms_pack_voltage_v',
  'compressor_input_voltage_v', 'compressor_output_current_a', 'compressor_output_voltage_v',
  'radiator_temp_c',
];

// The energy counter only ever moves in small steps (1.2-1.75 kWh). A reading is trusted only
// if another reading in the window is within this distance of it — this rejects one-off
// corrupt values such as 167,772 or 222,195 kWh that are "in range" but impossible.
const KWH_CONFIRM_DELTA = 10;

const ms = (t) => (t instanceof Date ? t.getTime() : new Date(t).getTime());

/**
 * The value to show for each held column: the newest non-null value no older than HOLD_MS
 * before the newest row.
 *
 * @param {object[]} rows  live_values_clean rows for one vehicle, NEWEST FIRST
 * @returns {object|null}  rows[0] with held columns filled in (rows[0] is not mutated)
 */
function buildHeldRow(rows, holdMs = HOLD_MS) {
  if (!rows || !rows.length) return null;
  const newest = rows[0];
  const cutoff = ms(newest.recorded_at) - holdMs;
  const inWindow = rows.filter((r) => ms(r.recorded_at) >= cutoff);
  const out = { ...newest };

  for (const col of HELD_COLUMNS) {
    if (out[col] != null) continue;
    const found = inWindow.find((r) => r[col] != null);
    out[col] = found ? found[col] : null;
  }

  const kwh = inWindow
    .map((r) => (r.total_kwh_consumed == null ? null : Number(r.total_kwh_consumed)))
    .filter((v) => v != null && Number.isFinite(v));
  out.total_kwh_consumed =
    kwh.find((v, i) => kwh.some((w, j) => j !== i && Math.abs(w - v) <= KWH_CONFIRM_DELTA)) ?? null;

  return out;
}

/**
 * Same rule for a chart series: a NULL point takes the previous valid value of that field if
 * it is no older than HOLD_MS; otherwise it stays NULL and the chart shows a gap.
 *
 * @param {object[]} points  OLDEST FIRST, each with recorded_at
 * @param {string[]} fields  fields to fill
 * @returns {object[]}       new array (input not mutated)
 */
function holdSeries(points, fields, holdMs = HOLD_MS) {
  const last = {}; // field -> { v, t }
  return points.map((p) => {
    const t = ms(p.recorded_at);
    const q = { ...p };
    for (const f of fields) {
      if (q[f] != null) {
        last[f] = { v: q[f], t };
      } else if (last[f] && t - last[f].t <= holdMs) {
        q[f] = last[f].v;
      }
    }
    return q;
  });
}

module.exports = { HOLD_MS, HELD_COLUMNS, KWH_CONFIRM_DELTA, buildHeldRow, holdSeries };
