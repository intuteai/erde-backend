// utils/formatLiveData.js

const toNumber = (v) => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const intervalToHours = (interval) => {
  if (!interval) return null;
  const { days = 0, hours = 0, minutes = 0, seconds = 0 } = interval;
  return days * 24 + hours + minutes / 60 + seconds / 3600;
};

const flattenAlarms = (alarms, out = {}) => {
  if (!alarms || typeof alarms !== "object") return out;

  for (const [k, v] of Object.entries(alarms)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      flattenAlarms(v, out);
    } else {
      out[`alarms_${k}`] = Boolean(v);
    }
  }
  return out;
};

// ────────────────────────────────────────────────
// Helpers used only for computing stats
// ────────────────────────────────────────────────

// Module arrays with every out-of-range or non-numeric reading replaced by null.
const sanitizeModules = (modules, min, max) => {
  if (!Array.isArray(modules)) return [];
  return modules.map((m) =>
    Array.isArray(m)
      ? m.map((v) => {
          const n = toNumber(v);
          return n != null && n >= min && n <= max ? n : null;
        })
      : []
  );
};

const flattenNumericModules = (modules) => {
  if (!Array.isArray(modules)) return [];
  return modules.flatMap((m) =>
    Array.isArray(m) ? m.map(toNumber).filter((v) => v != null) : []
  );
};

const computeStats = (values) => {
  if (!values.length) return { min: null, max: null, avg: null };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  return { min, max, avg };
};

// ────────────────────────────────────────────────
// String voltage stats (7 strings)
// Same ±0.1 / ±0.05 deviation logic as cell outliers.
// ────────────────────────────────────────────────
const computeStringVoltageStats = (rawValues) => {
  const numeric = rawValues.map(toNumber);
  const valid   = numeric.filter((v) => v != null);
  const pack    = computeStats(valid);

  const string_voltage_stats = numeric.map((v, i) => {
    let status  = null;
    let delta_v = null;

    if (v != null && pack.avg != null) {
      delta_v = v - pack.avg;
      if      (delta_v >  0.1)  status = "CRITICAL_HIGH";
      else if (delta_v >  0.05) status = "HIGH";
      else if (delta_v < -0.1)  status = "CRITICAL_LOW";
      else if (delta_v < -0.05) status = "LOW";
      else                       status = "OK";
    }

    return {
      string:  i + 1,
      value_v: v,
      delta_v: delta_v != null ? Math.round(delta_v * 1000) / 1000 : null,
      status,
    };
  });

  const outliers = valid.filter(
    (v) => pack.avg != null && Math.abs(v - pack.avg) > 0.1
  ).length;

  return {
    string_voltage_stats,
    string_voltage_pack: {
      min_v:    pack.min,
      max_v:    pack.max,
      avg_v:    pack.avg,
      outliers,
    },
  };
};

// ────────────────────────────────────────────────
// String temperature stats (8 strings)
// Same OK/WARN/CRITICAL thresholds as temp_module_stats.
// ────────────────────────────────────────────────
const computeStringTempStats = (rawValues) => {
  const numeric = rawValues.map(toNumber);
  const valid   = numeric.filter((v) => v != null);
  const pack    = computeStats(valid);

  const string_temp_stats = numeric.map((v, i) => {
    let status = null;
    if (v != null) {
      if      (v <= 45) status = "OK";
      else if (v <= 55) status = "WARN";
      else              status = "CRITICAL";
    }
    return { string: i + 1, value_c: v, status };
  });

  return {
    string_temp_stats,
    string_temp_pack: {
      min_c: pack.min,
      max_c: pack.max,
      avg_c: pack.avg,
    },
  };
};

function formatLiveData(row) {
  if (!row) return {};

  const r = row;

  // Input arrays (nested structure – coming from JSONB). Per-cell readings outside the
  // engineering ranges (cell voltage 0–4 V, battery temperature -20–150 °C) are shown as
  // null ("–") and left out of the min/max/avg stats — same rule as live_values_clean.
  const cellModules = sanitizeModules(r.cell_modules, 0, 4);
  const tempModules = sanitizeModules(r.temp_modules, -20, 150);

  // ────────────────────────────────────────────────
  // Cell voltage stats (pack + per module)
  // ────────────────────────────────────────────────
  const allCellValues = flattenNumericModules(cellModules);
  const cellPackStatsBase = computeStats(allCellValues);

  const cellOutliers =
    cellPackStatsBase.avg == null
      ? 0
      : allCellValues.filter((v) => Math.abs(v - cellPackStatsBase.avg) > 0.1)
          .length;

  const cell_pack_stats = {
    min_v:    cellPackStatsBase.min,
    max_v:    cellPackStatsBase.max,
    avg_v:    cellPackStatsBase.avg,
    outliers: cellOutliers,
  };

  const cell_module_stats = cellModules.map((mod, idx) => {
    const values = Array.isArray(mod)
      ? mod.map(toNumber).filter((v) => v != null)
      : [];
    const stats = computeStats(values);
    return {
      module: idx + 1,
      min_v:  stats.min,
      max_v:  stats.max,
      avg_v:  stats.avg,
    };
  });

  // ────────────────────────────────────────────────
  // Temperature stats (pack + per module)
  // ────────────────────────────────────────────────
  const allTempValues = flattenNumericModules(tempModules);
  const tempPackStatsBase = computeStats(allTempValues);

  const temp_pack_stats = {
    min_c: tempPackStatsBase.min,
    max_c: tempPackStatsBase.max,
    avg_c: tempPackStatsBase.avg,
  };

  const temp_module_stats = tempModules.map((mod, idx) => {
    const values = Array.isArray(mod)
      ? mod.map(toNumber).filter((v) => v != null)
      : [];
    const stats = computeStats(values);

    let status = null;
    if (stats.max != null) {
      if (stats.max <= 45)      status = "OK";
      else if (stats.max <= 55) status = "WARN";
      else                       status = "CRITICAL";
    }

    return {
      module: idx + 1,
      min_c:  stats.min,
      max_c:  stats.max,
      avg_c:  stats.avg,
      status,
    };
  });

  // ────────────────────────────────────────────────
  // String voltage stats (7 strings)
  // ────────────────────────────────────────────────
  const { string_voltage_stats, string_voltage_pack } = computeStringVoltageStats([
    r.string_voltage_1_v, r.string_voltage_2_v, r.string_voltage_3_v,
    r.string_voltage_4_v, r.string_voltage_5_v, r.string_voltage_6_v,
    r.string_voltage_7_v,
  ]);

  // ────────────────────────────────────────────────
  // String temperature stats (8 strings)
  // ────────────────────────────────────────────────
  const { string_temp_stats, string_temp_pack } = computeStringTempStats([
    r.string_temp_1_c, r.string_temp_2_c, r.string_temp_3_c,
    r.string_temp_4_c, r.string_temp_5_c, r.string_temp_6_c,
    r.string_temp_7_c, r.string_temp_8_c,
  ]);

  // ────────────────────────────────────────────────
  // Final output shape
  // ────────────────────────────────────────────────
  const data = {
    recorded_at: r.recorded_at ? r.recorded_at.toISOString() : null,

    // Battery core
    soc_percent:              toNumber(r.soc_percent),
    battery_status:           r.battery_status ?? null,
    stack_voltage_v:          toNumber(r.stack_voltage_v),
    dc_current_a:             toNumber(r.battery_current_a),
    charging_current_a:       toNumber(r.charger_current_demand_a),
    charger_voltage_demand_v: toNumber(r.charger_voltage_demand_v),

    // NEW — Battery health & capacity
    soh_percent:  toNumber(r.soh_percent),
    cycle_count:  r.cycle_count != null ? Number(r.cycle_count) : null,
    remaining_ah: toNumber(r.remaining_ah),
    charging_ah:  toNumber(r.charging_ah),

    // Pack-level BMS-reported min/max/avg (DO NOT TOUCH — come directly from BMS)
    max_voltage_v: toNumber(r.max_voltage_v),
    min_voltage_v: toNumber(r.min_voltage_v),
    avg_voltage_v: toNumber(r.avg_voltage_v),
    max_temp_c:    toNumber(r.max_temp_c),
    min_temp_c:    toNumber(r.min_temp_c),
    avg_temp_c:    toNumber(r.avg_temp_c),

    // Cell / temp module arrays + computed stats
    temp_modules:      tempModules,
    cell_modules:      cellModules,
    temp_pack_stats,
    temp_module_stats,
    cell_pack_stats,
    cell_module_stats,

    // NEW — String voltage arrays + computed stats
    string_voltage_stats,
    string_voltage_pack,

    // NEW — String temp arrays + computed stats
    string_temp_stats,
    string_temp_pack,

    // Motor / MCU
    motor_torque_nm:       toNumber(r.motor_torque_value),
    motor_torque_limit:    toNumber(r.motor_torque_limit),
    motor_operation_mode:  r.motor_operation_mode ?? null,
    motor_speed_rpm:       toNumber(r.motor_speed_rpm),
    motor_rotation_dir:    r.motor_rotation_dir ?? null,
    ac_current_a:          toNumber(r.motor_ac_current_a),
    motor_ac_voltage_v:    toNumber(r.motor_ac_voltage_v),
    dc_side_voltage_v:     toNumber(r.dc_side_voltage_v),
    mcu_enable_state:      r.mcu_enable_state?.trim() || null,
    motor_temp_c:          toNumber(r.motor_temp_c),
    mcu_temp_c:            toNumber(r.mcu_temp_c),
    radiator_temp_c:       toNumber(r.radiator_temp_c),

    // motor_status_word stored as varchar hex string (e.g. "0x001A") — pass through as-is
    motor_status_word:     r.motor_status_word ?? null,
    motor_freq_raw:        toNumber(r.motor_freq_raw),
    motor_total_wattage_w: toNumber(r.motor_total_wattage_w),

    // ODO / Trip
    total_hours:   intervalToHours(r.total_running_hrs),
    last_trip_hrs: intervalToHours(r.last_trip_hrs),
    total_kwh:     toNumber(r.total_kwh_consumed),
    last_trip_kwh: toNumber(r.last_trip_kwh),

    // DC-DC Converter
    dcdc_input_voltage_v:      toNumber(r.dcdc_input_voltage_v),
    dcdc_input_current_a:      toNumber(r.dcdc_input_current_a),
    dcdc_output_voltage_v:     toNumber(r.dcdc_output_voltage_v),
    dcdc_output_current_a:     toNumber(r.dcdc_output_current_a),
    dcdc_max_temp_c:           toNumber(r.dcdc_max_temp_c),
    dcdc_pri_a_mosfet_temp_c:  toNumber(r.dcdc_pri_a_mosfet_temp_c),
    dcdc_pri_c_mosfet_temp_c:  toNumber(r.dcdc_pri_c_mosfet_temp_c),
    dcdc_sec_ls_mosfet_temp_c: toNumber(r.dcdc_sec_ls_mosfet_temp_c),
    dcdc_sec_hs_mosfet_temp_c: toNumber(r.dcdc_sec_hs_mosfet_temp_c),
    dcdc_occurrence_count:     toNumber(r.dcdc_occurence_count),

    // BTMS
    btms_command_mode:    toNumber(r.btms_command_mode),
    btms_hv_request:      toNumber(r.btms_hv_request),
    btms_charge_status:   toNumber(r.btms_charge_status),
    bms_hv_relay_state:   toNumber(r.bms_hv_relay_state),
    btms_target_temp_c:   toNumber(r.btms_target_temp_c),
    bms_pack_voltage_v:   toNumber(r.bms_pack_voltage_v),
    bms_life_counter:     toNumber(r.bms_life_counter),
    btms_command_crc:     toNumber(r.btms_command_crc),
    btms_status_mode:     toNumber(r.btms_status_mode),
    btms_hv_relay_state:  toNumber(r.btms_hv_relay_state),
    btms_inlet_temp_c:    toNumber(r.btms_inlet_temp_c),
    btms_outlet_temp_c:   toNumber(r.btms_outlet_temp_c),
    btms_demand_power_kw: toNumber(r.btms_demand_power_kw),

    // Air Compressor
    compressor_input_voltage_v:  toNumber(r.compressor_input_voltage_v),
    compressor_input_current_a:  toNumber(r.compressor_input_current_a),
    compressor_output_voltage_v: toNumber(r.compressor_output_voltage_v),
    compressor_output_current_a: toNumber(r.compressor_output_current_a),

    // Peripherals
    hydraulic_oil_temp_c: toNumber(r.hydraulic_oil_temp_c),

    // Oil Motor (MCU2)
    oil_motor_speed_rpm:  toNumber(r.oil_motor_speed_rpm),
    oil_motor_temp_c:     toNumber(r.oil_motor_temp_c),
    oil_motor_torque_nm:       toNumber(r.oil_motor_torque_nm),
    oil_motor_ac_current_a:    toNumber(r.oil_motor_ac_current_a),
    oil_motor_mcu_temp_c:      toNumber(r.oil_motor_mcu_temp_c),
    oil_motor_radiator_temp_c: toNumber(r.oil_motor_radiator_temp_c),

    // EVCC1 — EV Charging Controller
    evcc1_pwr_stat:               toNumber(r.evcc1_pwr_stat),
    evcc1_socket_stat:            toNumber(r.evcc1_socket_stat),
    evcc1_evse_stat:              toNumber(r.evcc1_evse_stat),
    evcc1_evse_chg_finished:      toNumber(r.evcc1_evse_chg_finished),
    evcc1_evse_processing:        toNumber(r.evcc1_evse_processing),
    evcc1_evse_isol_stat:         toNumber(r.evcc1_evse_isol_stat),
    evcc1_evse_transfer_type:     toNumber(r.evcc1_evse_transfer_type),
    evcc1_evse_notification:      toNumber(r.evcc1_evse_notification),
    evcc1_evse_pwr_delivery:      toNumber(r.evcc1_evse_pwr_delivery),
    evcc1_chg_finished:           toNumber(r.evcc1_chg_finished),
    evcc1_cp_stat:                toNumber(r.evcc1_cp_stat),
    evcc1_s2_on_stat:             toNumber(r.evcc1_s2_on_stat),
    evcc1_pd_stat:                toNumber(r.evcc1_pd_stat),
    evcc1_duty_value:             toNumber(r.evcc1_duty_value),
    evcc1_lock_stat:              toNumber(r.evcc1_lock_stat),
    evcc1_aag_value:              toNumber(r.evcc1_aag_value),
    evcc1_error_code:             toNumber(r.evcc1_error_code),
    evcc1_step_num:               toNumber(r.evcc1_step_num),
    evcc1_evse_max_delay_s:       toNumber(r.evcc1_evse_max_delay_s),
    evcc1_evse_max_volt_v:        toNumber(r.evcc1_evse_max_volt_v),
    evcc1_evse_max_curr_a:        toNumber(r.evcc1_evse_max_curr_a),
    evcc1_evse_out_volt_v:        toNumber(r.evcc1_evse_out_volt_v),
    evcc1_evse_out_curr_a:        toNumber(r.evcc1_evse_out_curr_a),
    evcc1_evse_min_volt_v:        toNumber(r.evcc1_evse_min_volt_v),
    evcc1_evse_min_curr_a:        toNumber(r.evcc1_evse_min_curr_a),
    evcc1_evse_max_pwr_w:         toNumber(r.evcc1_evse_max_pwr_w),
    evcc1_lock_status:            toNumber(r.evcc1_lock_status),
    evcc1_lock_alarm:             toNumber(r.evcc1_lock_alarm),
    evcc1_dcac_chg_mode:          toNumber(r.evcc1_dcac_chg_mode),
    evcc1_evse_evcc_chg_finished: toNumber(r.evcc1_evse_evcc_chg_finished),
    evcc1_ac_max_current_value_a: toNumber(r.evcc1_ac_max_current_value_a),

    // Computed output power
    output_power_kw: null,
  };

  if (data.stack_voltage_v != null && data.dc_current_a != null) {
    data.output_power_kw =
      (data.stack_voltage_v * Math.abs(data.dc_current_a)) / 1000;
  }

  Object.assign(data, flattenAlarms(r.alarms));

  return data;
}

module.exports = { formatLiveData };