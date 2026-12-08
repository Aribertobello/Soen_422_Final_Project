
const express = require('express');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;


const STATE_NAMES = ['START', 'RED_RED', 'GREEN_RED', 'YELLOW_RED', 'RED_BROW', 'RED_GREEN', 'RED_YELLOW', 'PED_CROSSING'];


const OWN_POST_STALE_MS = 3000;  
const LORA_FRESH_MS = 3000;      
const RED_BROW = STATE_NAMES.indexOf('RED_BROW');
const RED_GREEN = STATE_NAMES.indexOf('RED_GREEN');
const PED_CROSSING = STATE_NAMES.indexOf('PED_CROSSING');
const FAULT = STATE_NAMES.indexOf('FAULT');

const TICK_MS = 50;
const FIXED_CYCLE_TICKS = 20 + 80 + 20 + 100 + 80;


const SPACING_CM = 22;
const DESIGN_SPEED_CM_S = 4;
const TARGET_OFFSET_MS = (SPACING_CM / DESIGN_SPEED_CM_S) * 1000; // 5.5 s
const MAX_EXTENSION_MS = 10000; 
const DEADBAND_MS = 500;      


const BIKE_EXTENSIONS_ENABLED = true;
const BIKE_WINDOW_MS = 100 * TICK_MS;

const BIKE_HOLD_MS = 2500;
const MAX_BIKE_EXTENSION_MS = 10000;
const BIKE_TRIP_TIMEOUT_MS = 20000;
const MIN_TRIP_MS = 1000;

const app = express();
app.use(express.json());

// per intersection state
const latestById = {};
const bike_ROW_start_by_id = {};
const decision_by_id = {};
const detection_by_id = {};


let bike_trip = null;
let last_trip = null;

app.post('/api/state', (req, res) => {
  const status = req.body;
  const received_at = new Date().toISOString();
  const intersection_id = status.intersection_id;

  // runs after this handler has replied
  setImmediate(log_post, status, received_at, req.ip);
  report_fault_changes(intersection_id, status);
  setImmediate(relay_lora_neighbor, intersection_id, status);

  const defaults = status.default_green_windows_ticks;
  if (!Array.isArray(defaults) || defaults.length !== 2) {
    latestById[intersection_id] = { received_at, from: req.ip, status, sync: null };
    return res.json({}); 
  }


  const plan = plan_override?.green_windows_ticks ?? defaults;

  // First RED_BROW post of a new cycle: record when the bike window started, then decide this cycle's extension
  const last_start = bike_ROW_start_by_id[intersection_id];
  if (status.state === RED_BROW && (last_start === undefined || last_start.cycle_id !== status.cycle_id)) {
    // the TTGO's NTP time when it received the status; the server's clock until the TTGO has synced
    const status_at_ms = status.status_at_ms ?? Date.now();
    bike_ROW_start_by_id[intersection_id] = {
      cycle_id: status.cycle_id,
      at_ms: status_at_ms - status.state_elapsed_ms,
    };
    decision_by_id[intersection_id] = green_extension(intersection_id, status.cycle_id, plan);
  }

  track_bike(intersection_id, status);
  if (BIKE_EXTENSIONS_ENABLED && status.state === RED_GREEN) {
    bike_extension(intersection_id, status, plan);  // a bike at this stop line
    if (intersection_id === 2) bike_early_warning(status, plan); // a bike on its way from intersection 1
  }

  // Same answer for every post in the cycle the decision was made for; the plan for any other cycle
  const decision = decision_by_id[intersection_id];
  const corridor_ticks = decision && decision.cycle_id === status.cycle_id
    ? corridor_total_ticks(decision, plan)
    : plan[1];

  latestById[intersection_id] = { received_at, from: req.ip, status, sync: decision ?? null };

  res.json({
    cycle_id: status.cycle_id,
    green_windows_ticks: [plan[0], corridor_ticks],
    ...wave_sign(),
  });
});

app.get('/api/state', (req, res) => {
  res.json(latestById);
});

app.get('/api/bikes', (req, res) => {
  expire_bike_trip(Date.now());
  res.json({ now_ms: Date.now(), trip: bike_trip, last_trip });
});


const PLAN_MIN_TICKS = 100; 
const PLAN_MAX_TICKS = 900; 
let plan_override = null;   

function plan_response() {
  return { override: plan_override, limits_ticks: [PLAN_MIN_TICKS, PLAN_MAX_TICKS], tick_ms: TICK_MS };
}

app.get('/api/plan', (req, res) => {
  res.json(plan_response());
});

app.put('/api/plan', (req, res) => {
  const greens = req.body?.green_windows_ticks;
  if (greens === null) {
    plan_override = null;
    console.log('signal plan: back to the Nano defaults');
    return res.json(plan_response());
  }
  const valid = Array.isArray(greens) && greens.length === 2 &&
    greens.every(t => Number.isInteger(t) && t >= PLAN_MIN_TICKS && t <= PLAN_MAX_TICKS);
  if (!valid) {
    return res.status(400).json({
      error: `green_windows_ticks must be [cross, corridor] in whole ticks from ${PLAN_MIN_TICKS} to ${PLAN_MAX_TICKS} ` +
        `(${PLAN_MIN_TICKS * TICK_MS / 1000}-${PLAN_MAX_TICKS * TICK_MS / 1000} s), or null for the defaults`,
    });
  }
  plan_override = { green_windows_ticks: greens, set_at: new Date().toISOString() };
  console.log(`signal plan: cross street ${greens[0] * TICK_MS / 1000} s, corridor ${greens[1] * TICK_MS / 1000} s (manual)`);
  res.json(plan_response());
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on port ${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) {
        console.log(`  TTGO serverName: "http://${a.address}:${PORT}/api/state"`);
      }
    }
  }
});

function log_post(status, received_at, ip) {
  const state_name = STATE_NAMES[status.state] ?? status.state;
  console.log(
    `[${received_at}] #${status.intersection_id} ${ip} cycle=${status.cycle_id} ` +
    `state=${state_name} elapsed=${status.state_elapsed_ms}ms ` +
    (status.ped_request !== undefined ? `ped_request=${status.ped_request} ` : '') +
    // age of the status by the TTGO's NTP clock: roughly 10-300 ms; negative or seconds means a clock is off
    (status.status_at_ms !== undefined ? `age=${Date.now() - status.status_at_ms}ms ` : 'age=? (no NTP yet) ') +
    (status.fault_code ? `fault=${FAULT_NAMES[status.fault_code] ?? status.fault_code} ` : '') +
    (status.nano_silent ? 'NANO_SILENT ' : '') +
    `green=${JSON.stringify(status.green_windows_ticks)} ir=${JSON.stringify(status.sensors ?? [])} ` +
    lora_summary(status.lora)
  );
}

function lora_summary(lora) {
  if (!lora) return '';
  if (!lora.ok) return 'lora=off';
  const n = lora.neighbor;
  if (!n) return 'lora=nothing heard';
  const lost = n.age_ms > LORA_FRESH_MS ? ' LOST' : '';
  return `lora=hears #${n.intersection_id} (${(n.age_ms / 1000).toFixed(1)} s ago, ${n.rssi} dBm)${lost}`;
}

const last_health_by_id = {};
function report_fault_changes(intersection_id, status) {
  const health = { fault_code: status.fault_code ?? 0, nano_silent: !!status.nano_silent };
  const prev = last_health_by_id[intersection_id] ?? { fault_code: 0, nano_silent: false };
  last_health_by_id[intersection_id] = health;
  if (health.fault_code !== prev.fault_code) {
    console.log(health.fault_code
      ? `!!! #${intersection_id} FAULT: ${FAULT_NAMES[health.fault_code] ?? health.fault_code} (flashing red until its reset button)`
      : `#${intersection_id} fault cleared`);
  }
  if (health.nano_silent !== prev.nano_silent) {
    console.log(health.nano_silent
      ? `!!! #${intersection_id} Nano silent: its TTGO has had no status for 2 s`
      : `#${intersection_id} Nano back`);
  }
}

function relay_lora_neighbor(reporter_id, status) {
  const n = status.lora?.neighbor;
  if (!n || n.age_ms > LORA_FRESH_MS || n.intersection_id === reporter_id) return;
  const own = latestById[n.intersection_id];
  const own_is_current = own && !own.via_lora && Date.now() - Date.parse(own.received_at) <= OWN_POST_STALE_MS;
  if (own_is_current) return;

  if (!own?.via_lora) console.log(`#${n.intersection_id}: no posts of its own, following it over LoRa via #${reporter_id}`);
  const relayed = {
    intersection_id: n.intersection_id,
    cycle_id: n.cycle_id,
    state: n.state,
    state_elapsed_ms: n.state_elapsed_ms,
    status_at_ms: n.status_at_ms,
    green_windows_ticks: n.green_windows_ticks,
    default_green_windows_ticks: own?.status.default_green_windows_ticks, // not sent over LoRa; they never change
    ped_request: n.ped_request,
    fault_code: n.fault_code,
    nano_silent: n.nano_silent,
    sensors: [{ distance_cm: null, present: !!n.bike_present }],
  };
  report_fault_changes(n.intersection_id, relayed);
  latestById[n.intersection_id] = {
    received_at: new Date(Date.now() - n.age_ms).toISOString(), // when the reporter heard it
    from: `LoRa via #${reporter_id}`,
    via_lora: { reporter_id, rssi: n.rssi, snr: n.snr, server_ok: n.server_ok },
    status: relayed,
    sync: own?.sync ?? null,
  };
}

function wrap_to_half_cycle(offset_ms, cycle_ms) {
  const wrapped = ((offset_ms % cycle_ms) + cycle_ms) % cycle_ms;
  return wrapped >= cycle_ms / 2 ? wrapped - cycle_ms : wrapped;
}

function green_extension(intersection_id, cycle_id, defaults) {
  const cycle_ms = (FIXED_CYCLE_TICKS + defaults[0] + defaults[1]) * TICK_MS;
  const start1 = bike_ROW_start_by_id[1];
  const start2 = bike_ROW_start_by_id[2];
  const no_wave = { cycle_id, extension_ticks: 0, error_ms: null, ahead: null, bike_total_ticks: 0 };

  if (start1 === undefined || start2 === undefined) return no_wave; 
  const other_start = intersection_id === 1 ? start2 : start1;
  const this_start = intersection_id === 1 ? start1 : start2;
  if (this_start.at_ms - other_start.at_ms > 2 * cycle_ms) return no_wave;

  const error_ms = wrap_to_half_cycle(start2.at_ms - start1.at_ms - TARGET_OFFSET_MS, cycle_ms);
  const ahead = error_ms > 0 ? 1 : 2;

  let extension_ms = 0;
  if (ahead === intersection_id && Math.abs(error_ms) >= DEADBAND_MS) {
    extension_ms = Math.min(Math.abs(error_ms), MAX_EXTENSION_MS);
  }
  const extension_ticks = Math.round(extension_ms / TICK_MS);

  console.log(
    `#${intersection_id} green wave, cycle ${cycle_id}: error ${(error_ms / 1000).toFixed(2)} s, ` +
    `#${ahead} ahead -> ` +
    (extension_ticks > 0 ? `corridor green +${(extension_ticks * TICK_MS / 1000).toFixed(2)} s` : 'no change')
  );
  return { cycle_id, extension_ticks, error_ms, ahead, bike_total_ticks: 0 };
}

function corridor_total_ticks(decision, defaults) {
  return Math.max(defaults[1] + decision.extension_ticks, decision.bike_total_ticks);
}

function decision_for_cycle(intersection_id, cycle_id) {
  const decision = decision_by_id[intersection_id];
  if (decision && decision.cycle_id === cycle_id) return decision;
  const fresh = {
    cycle_id,
    extension_ticks: 0,
    error_ms: decision?.error_ms ?? null,
    ahead: decision?.ahead ?? null,
    bike_total_ticks: 0,
  };
  decision_by_id[intersection_id] = fresh;
  return fresh;
}

function status_time_ms(status) {
  return status.status_at_ms ?? Date.now();
}

function elapsed_now_ms(status) {
  const age_ms = status.status_at_ms !== undefined ? Math.min(Math.max(Date.now() - status.status_at_ms, 0), 2000) : 0;
  return status.state_elapsed_ms + age_ms;
}

function expire_bike_trip(now_ms) {
  if (bike_trip && now_ms - bike_trip.departed_at_ms > BIKE_TRIP_TIMEOUT_MS) {
    console.log(`bike trip from #1 dropped: not seen at #2 within ${BIKE_TRIP_TIMEOUT_MS / 1000} s`);
    bike_trip = null;
  }
}


function track_bike(intersection_id, status) {
  const sensor = status.sensors?.[0];
  const present = !!sensor?.present;
  const prev = detection_by_id[intersection_id];
  const is_new = present && (!prev || !prev.present);
  // The TTGO stamps when the detection started; without NTP, the server's clock when the post arrived
  const since_ms = is_new ? (sensor.detected_at_ms ?? Date.now()) : prev?.since_ms;
  const det = { present, since_ms, departed: is_new ? false : !!prev?.departed };
  detection_by_id[intersection_id] = det;
  expire_bike_trip(Date.now());

  if (intersection_id === 1 && present && !det.departed &&
      (status.state === RED_BROW || status.state === RED_GREEN)) {
    const phase_start_ms = status_time_ms(status) - status.state_elapsed_ms;
    const window_open_ms = status.state === RED_BROW ? phase_start_ms : phase_start_ms - BIKE_WINDOW_MS;
    const departed_at_ms = Math.max(det.since_ms, window_open_ms);
    bike_trip = { departed_at_ms, expected_at_ms: departed_at_ms + (SPACING_CM / DESIGN_SPEED_CM_S) * 1000 };
    det.departed = true;
    console.log(`bike left #1, expected at #2 in ${((bike_trip.expected_at_ms - Date.now()) / 1000).toFixed(1)} s`);
  }

  if (intersection_id === 2 && is_new && bike_trip) {
    const travel_ms = det.since_ms - bike_trip.departed_at_ms;
    if (travel_ms >= MIN_TRIP_MS) {
      last_trip = {
        departed_at_ms: bike_trip.departed_at_ms,
        arrived_at_ms: det.since_ms,
        travel_ms,
        speed_cm_s: SPACING_CM / (travel_ms / 1000),
      };
      bike_trip = null;
      console.log(`bike reached #2: ${SPACING_CM} cm in ${(travel_ms / 1000).toFixed(2)} s = ${last_trip.speed_cm_s.toFixed(2)} cm/s`);
    }
  }
}

// Makes this cycle's corridor green last at least needed_ms in total, for a bike. The total only grows,
// so repeated or late replies are harmless; it is capped at MAX_BIKE_EXTENSION_MS past the planned total
// (default + green-wave extension), so a bike left in the beam can't hold the green forever.
// The Nano still caps every green at 45 s.
function grant_bike_green(intersection_id, cycle_id, defaults, needed_ms, why) {
  const decision = decision_for_cycle(intersection_id, cycle_id);
  const needed_ticks = Math.ceil(needed_ms / TICK_MS);
  if (needed_ticks <= corridor_total_ticks(decision, defaults)) return; // the green already lasts long enough

  const planned_ticks = defaults[1] + decision.extension_ticks;
  const total_ticks = Math.min(needed_ticks, planned_ticks + MAX_BIKE_EXTENSION_MS / TICK_MS);
  if (total_ticks <= decision.bike_total_ticks) return; // already granted (or at the cap)
  decision.bike_total_ticks = total_ticks;

  console.log(
    `#${intersection_id} bike, cycle ${cycle_id}: ${why} -> corridor green ${(total_ticks * TICK_MS / 1000).toFixed(2)} s` +
    (total_ticks < needed_ticks ? ' (capped)' : '')
  );
}

// Called on every RED_GREEN post. A bike at the stop line keeps the corridor green on for BIKE_HOLD_MS more,
// long enough to get across. The sensor only sees the last 1 cm before the line (about 0.25 s of warning),
// so this is a hold, not a prediction; while the bike stays in the zone, each post pushes the end out again.
function bike_extension(intersection_id, status, defaults) {
  if (!status.sensors?.[0]?.present) return;
  grant_bike_green(intersection_id, status.cycle_id, defaults, elapsed_now_ms(status) + BIKE_HOLD_MS,
    'at the stop line');
}


function bike_early_warning(status, defaults) {
  if (!bike_trip) return;
  const green_start_ms = status_time_ms(status) - status.state_elapsed_ms;
  const needed_ms = bike_trip.expected_at_ms + BIKE_HOLD_MS - green_start_ms;
  grant_bike_green(2, status.cycle_id, defaults, needed_ms,
    `expected from #1 in ${((bike_trip.expected_at_ms - Date.now()) / 1000).toFixed(1)} s`);
}


const WAVE_SIGN_MAX_ERROR_MS = 2000; 

function wave_sign() {
  const no_wave = (wave_status) => ({ wave_speed_cm_s: null, wave_status });
  for (const id of [1, 2]) {
    const entry = latestById[id];
    if (!entry || entry.via_lora || Date.now() - Date.parse(entry.received_at) > OWN_POST_STALE_MS) {
      return no_wave('offline');
    }
    const status = entry.status;
    if (status.fault_code > 0 || status.nano_silent || status.state === FAULT) return no_wave('fault');
    if (status.state === PED_CROSSING) return no_wave('crossing');
  }
  const error_ms = latest_wave_error_ms();
  if (error_ms === null || Math.abs(error_ms) > WAVE_SIGN_MAX_ERROR_MS) return no_wave('syncing');
  return { wave_speed_cm_s: DESIGN_SPEED_CM_S, wave_status: 'ok' };
}

// The most recent green-wave error: from the intersection whose bike window started last
function latest_wave_error_ms() {
  const start1 = bike_ROW_start_by_id[1];
  const start2 = bike_ROW_start_by_id[2];
  if (start1 === undefined || start2 === undefined) return null;
  const latest_id = start2.at_ms >= start1.at_ms ? 2 : 1;
  return decision_by_id[latest_id]?.error_ms ?? null;
}
