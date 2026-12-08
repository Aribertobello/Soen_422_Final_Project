import { useEffect, useState } from 'react'
import { TrafficView, type IntersectionView, type TripView } from './TrafficView'
import { SignalPlanPanel, type SignalPlan } from './SignalPlanPanel'

interface SensorReading {
    distance_cm: number | null,  
    present: boolean,            
    detected_at_ms?: number,     
}

interface NanoStatus {
    intersection_id: number,
    cycle_id: number,
    state: number,
    state_elapsed_ms: number,
    ped_request?: boolean,
    status_at_ms?: number,                   
    default_green_windows_ticks?: [number, number],
    green_windows_ticks?: [number, number],    
    sensors?: SensorReading[],
    nano_silent?: boolean,                    
    lora?: LoraInfo,                           
}


interface LoraNeighbor {
    intersection_id: number,
    age_ms: number,            
    rssi: number,
    snr: number,
    nano_silent: boolean,
    server_ok: boolean,        
}

interface LoraInfo {
    ok: boolean,               
    tx: number,
    rx: number,
    neighbor?: LoraNeighbor,   
}

interface SyncDecision {
    cycle_id: number,
    extension_ticks: number,
    error_ms: number | null,   
    ahead: number | null,
    bike_total_ticks: number,  
}

interface ServerEntry {
    received_at: string,
    from: string,
    status: NanoStatus,
    sync: SyncDecision | null,
    
    via_lora?: { reporter_id: number, rssi: number, snr: number, server_ok: boolean },
}

type ServerState = Record<string, ServerEntry>

interface BikeTrip {
    departed_at_ms: number,   
    expected_at_ms: number,   
}

interface CompletedTrip {
    departed_at_ms: number,
    arrived_at_ms: number,
    travel_ms: number,
    speed_cm_s: number,      
}

interface BikesState {
    now_ms: number,           
    trip: BikeTrip | null,
    last_trip: CompletedTrip | null,
}


const STATE_NAMES = ['START', 'RED_RED', 'GREEN_RED', 'YELLOW_RED', 'RED_BROW', 'RED_GREEN', 'RED_YELLOW', 'PED_CROSSING']


const LORA_LOST_MS = 3000  // TTGO's LORA_LINK_TIMEOUT_MS
const TICK_MS = 50
// Fixed phase lengths in ticks (AruinoNano.ino); the two greens come from green_windows_ticks
const FIXED_PHASE_TICKS: Record<string, number> = {
    START: 1, RED_RED: 20, YELLOW_RED: 80, RED_BROW: 100, RED_YELLOW: 80, PED_CROSSING: 300,
}
const DEADBAND_MS = 500  // server's DEADBAND_MS: errors under this are left alone ("in sync")

// ---- Dashboard settings ----
const POLL_MS = 1000
const OFFLINE_AFTER_MS = 3000   // no status for this long: the intersection is shown offline
const CLOCK_MS = 200            // re-render rate for the phase timers between polls

const seconds = (ticks: number) => (ticks * TICK_MS) / 1000
const fmt = (s: number, digits = 1) => `${s.toFixed(digits)}\u00a0s`  // nbsp: "5.0 s" never wraps
const signed = (s: number, digits = 1) => `${s >= 0 ? '+' : '−'}${Math.abs(s).toFixed(digits)}\u00a0s`

function stateName(state: number) {
    return STATE_NAMES[state] ?? `#${state}`
}

// How long this phase runs, in ms, given the greens the Nano reported
function phaseLengthMs(name: string, greens: [number, number] | undefined): number | null {
    if (name === 'GREEN_RED') return greens ? greens[0] * TICK_MS : null
    if (name === 'RED_GREEN') return greens ? greens[1] * TICK_MS : null
    const fixed = FIXED_PHASE_TICKS[name]
    return fixed !== undefined ? fixed * TICK_MS : null
}

// Everything the view and cards need from one server entry, as of `now`.
// planGreens: the manual signal plan's greens, or null when the Nano defaults are in force.
function derive(entry: ServerEntry, now: number, planGreens: [number, number] | null) {
    const { status, sync } = entry
    const name = stateName(status.state)
    const sinceReceived = now - Date.parse(entry.received_at)
    const online = sinceReceived <= OFFLINE_AFTER_MS

    // Time spent in the phase now: the reported elapsed time plus the status's age.
    // The NTP stamp is better (it leaves out HTTP delay); the arrival time is the fallback.
    const ageMs = status.status_at_ms !== undefined ? now - status.status_at_ms : sinceReceived
    const lengthMs = phaseLengthMs(name, status.green_windows_ticks)
    const elapsedMs = Math.max(0, status.state_elapsed_ms + Math.max(0, ageMs))

    const defaults = status.default_green_windows_ticks
    const greens = status.green_windows_ticks
    // the greens the server builds on: the manual plan, else the Nano defaults
    const base = planGreens ?? defaults
    const corridorExtTicks = base && greens ? Math.max(0, greens[1] - base[1]) : 0

    // Why the corridor green is longer: the green-wave correction and/or a bike, for this cycle only
    const thisCycle = sync && sync.cycle_id === status.cycle_id ? sync : null
    const waveTicks = thisCycle?.extension_ticks ?? 0
    const plannedTicks = base ? base[1] + waveTicks : 0
    const bikeTicks = thisCycle && base ? Math.max(0, thisCycle.bike_total_ticks - plannedTicks) : 0

    const sensor = status.sensors?.[0]
    const nanoSilent = !!status.nano_silent

    const view: IntersectionView = {
        id: status.intersection_id,
        online,
        state: name,
        ped_request: !!status.ped_request,
        bike_present: !!sensor?.present,
        corridor_extension_s: seconds(corridorExtTicks),
        nano_silent: nanoSilent,
        via_lora: !!entry.via_lora,
    }

    return {
        view, entry, name, sinceReceived, elapsedMs, lengthMs, defaults, greens, base, manual: planGreens !== null,
        waveTicks, bikeTicks, sensor, ntp: status.status_at_ms !== undefined,
    }
}

type Derived = ReturnType<typeof derive>

function StatusDot({ online }: { online: boolean }) {
    return (
        <span className={`pill ${online ? 'pill-ok' : 'pill-bad'}`}>
            <span aria-hidden>{online ? '●' : '○'}</span> {online ? 'Online' : 'Offline'}
        </span>
    )
}

function PhaseBar({ elapsedMs, lengthMs }: { elapsedMs: number, lengthMs: number | null }) {
    if (lengthMs === null) return null
    const fraction = Math.min(elapsedMs / lengthMs, 1)
    return (
        <div className="phase-bar" role="progressbar" aria-valuemin={0} aria-valuemax={lengthMs}
             aria-valuenow={Math.min(elapsedMs, lengthMs)}>
            <div style={{ width: `${fraction * 100}%` }} />
        </div>
    )
}

function SyncLine({ sync }: { sync: SyncDecision | null }) {
    if (!sync || sync.error_ms === null) return <dd className="muted">waiting for both intersections</dd>
    const err = sync.error_ms
    const inSync = Math.abs(err) < DEADBAND_MS
    return (
        <dd>
            {signed(err / 1000, 2)}{' '}
            <span className="muted">
                {inSync ? '· in sync' : `· #${sync.ahead} ahead (#2 ${err > 0 ? 'late' : 'early'})`}
            </span>
        </dd>
    )
}

function SafetyLine({ d }: { d: Derived }) {
    const { view, entry } = d
    if (view.nano_silent) {
        return <dd><strong>Nano not responding</strong> <span className="muted">· no status for 2&nbsp;s; showing its last one</span></dd>
    }
    return <dd className="muted">monitor OK</dd>
}

// This TTGO's LoRa link to its neighbour, or how this entry reached the server over LoRa
function LoraLine({ entry }: { entry: ServerEntry }) {
    if (entry.via_lora) {
        const v = entry.via_lora
        return (
            <dd>
                no Wi-Fi posts · heard over LoRa by #{v.reporter_id}{' '}
                <span className="muted">({v.rssi}&nbsp;dBm)</span>
            </dd>
        )
    }
    const lora = entry.status.lora
    if (!lora) return <dd className="muted">no LoRa code on this TTGO</dd>
    if (!lora.ok) return <dd className="muted">radio off or not found</dd>
    const n = lora.neighbor
    if (!n) return <dd className="muted">nothing heard yet · {lora.tx} sent</dd>
    const lost = n.age_ms > LORA_LOST_MS
    return (
        <dd>
            {lost ? <strong>lost #{n.intersection_id}</strong> : <>hears #{n.intersection_id}</>}{' '}
            <span className="muted">
                · {fmt(n.age_ms / 1000)} ago · {n.rssi}&nbsp;dBm
                {!lost && !n.server_ok && ` · #${n.intersection_id} can't reach the server`}
            </span>
        </dd>
    )
}

function IntersectionCard({ d }: { d: Derived }) {
    const { view, entry, name, elapsedMs, lengthMs, base, manual, greens, waveTicks, bikeTicks, sensor } = d
    const baseLabel = manual ? 'plan' : 'default'
    const status = entry.status
    const alarm = view.online && (view.nano_silent)

    return (
        <article className={`card ${view.online ? '' : 'card-offline'} ${alarm ? 'card-fault' : ''}`}>
            <header>
                <h3>Intersection {view.id}</h3>
                <span className="pills">
                    {alarm && (
                        <span className="pill pill-bad"><span aria-hidden>▲</span></span>
                    )}
                    {view.online && view.via_lora && <span className="pill"><span aria-hidden>⇄</span> via LoRa</span>}
                    <StatusDot online={view.online} />
                </span>
            </header>
            <dl>
                <dt>Safety</dt>
                <SafetyLine d={d} />

                <dt>Phase</dt>
                <dd>
                    <strong>{name}</strong>{' '}
                    <span className="muted">
                        {fmt(Math.min(elapsedMs, lengthMs ?? elapsedMs) / 1000)}
                        {lengthMs !== null && `\u00a0/\u00a0${fmt(lengthMs / 1000)}`}
                    </span>
                    <PhaseBar elapsedMs={elapsedMs} lengthMs={lengthMs} />
                </dd>

                <dt>Cycle</dt>
                <dd>#{status.cycle_id}</dd>

                <dt>Cross green</dt>
                <dd>
                    {greens ? fmt(seconds(greens[0])) : '—'}
                    {base && greens && greens[0] !== base[0] && (
                        <span className="muted"> ({baseLabel} {fmt(seconds(base[0]))})</span>
                    )}
                </dd>

                <dt>Corridor green</dt>
                <dd>
                    {greens ? fmt(seconds(greens[1])) : '—'}
                    {base && greens && greens[1] !== base[1] && (
                        <span className="muted"> ({baseLabel} {fmt(seconds(base[1]))})</span>
                    )}
                    {(waveTicks > 0 || bikeTicks > 0) && (
                        <div className="tags">
                            {waveTicks > 0 && <span className="tag">wave {signed(seconds(waveTicks))}</span>}
                            {bikeTicks > 0 && <span className="tag">bike {signed(seconds(bikeTicks))}</span>}
                        </div>
                    )}
                </dd>

                <dt>Green-wave error</dt>
                <SyncLine sync={entry.sync} />

                <dt>Sensor</dt>
                <dd>
                    {sensor?.present ? 'bike at the stop line' : <span className="muted">clear</span>}
                    {sensor && sensor.distance_cm != null && (
                        <span className="muted"> · reads {sensor.distance_cm.toFixed(1)}&nbsp;cm</span>
                    )}
                </dd>

                <dt>Pedestrian</dt>
                <dd>
                    {name === 'PED_CROSSING' ? 'crossing now'
                        : view.ped_request ? 'waiting' : <span className="muted">no request</span>}
                </dd>

                <dt>LoRa</dt>
                <LoraLine entry={entry} />

                <dt>Last status</dt>
                <dd className="muted">
                    {fmt(Math.max(0, d.sinceReceived) / 1000)} ago from {entry.from.replace(/^::ffff:/, '')}
                    {!d.ntp && ' · no NTP yet'}
                </dd>
            </dl>
        </article>
    )
}


function tripView(bikes: BikesState | null, serverNow: number): TripView | null {
    const trip = bikes?.trip
    if (!trip) return null
    const progress = (serverNow - trip.departed_at_ms) / (trip.expected_at_ms - trip.departed_at_ms)
    const dueIn = (trip.expected_at_ms - serverNow) / 1000
    return { progress, label: dueIn >= 0 ? `due in ${fmt(dueIn)}` : `${fmt(-dueIn)} late` }
}

function BikePanel({ bikes, serverNow }: { bikes: BikesState | null, serverNow: number }) {
    if (!bikes) return null
    const { trip, last_trip } = bikes
    return (
        <div className="bike-panel">
            <div>
                <span className="muted">Bike between #1 and #2: </span>
                {trip
                    ? <>left {fmt((serverNow - trip.departed_at_ms) / 1000)} ago, due at #2{' '}
                        {trip.expected_at_ms >= serverNow
                            ? `in ${fmt((trip.expected_at_ms - serverNow) / 1000)}`
                            : `${fmt((serverNow - trip.expected_at_ms) / 1000)} ago`}</>
                    : <span className="muted">none</span>}
            </div>
            <div>
                <span className="muted">Last trip: </span>
                {last_trip
                    ? <>{(last_trip.speed_cm_s).toFixed(1)}&nbsp;cm/s{' '}
                        <span className="muted">
                            ({fmt(last_trip.travel_ms / 1000)}, {fmt((serverNow - last_trip.arrived_at_ms) / 1000, 0)} ago)
                        </span></>
                    : <span className="muted">none yet</span>}
            </div>
        </div>
    )
}

export function LiveTrafficView() {
    const [data, setData] = useState<ServerState>({})
    const [bikes, setBikes] = useState<BikesState | null>(null)
    const [plan, setPlan] = useState<SignalPlan | null>(null)
    const [clockOffset, setClockOffset] = useState(0) // server clock - ours
    const [error, setError] = useState<string | null>(null)
    const [lastOk, setLastOk] = useState<number | null>(null)
    const [now, setNow] = useState(() => Date.now())

    useEffect(() => {
        let cancelled = false
        let controller: AbortController | null = null

        async function poll() {
            controller?.abort()
            controller = new AbortController()
            try {
                const res = await fetch('/api/state', { signal: controller.signal })
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                const json = (await res.json()) as ServerState
                if (cancelled) return
                setData(json)
                setError(null)
                setLastOk(Date.now())
            } catch (e) {
                if (cancelled || (e instanceof DOMException && e.name === 'AbortError')) return
                setError(e instanceof Error ? e.message : String(e))
                return
            }
            try {
                const res = await fetch('/api/bikes', { signal: controller.signal })
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                const json = (await res.json()) as BikesState
                if (cancelled) return
                setBikes(json)
                setClockOffset(json.now_ms - Date.now())
            } catch (e) {
                if (cancelled || (e instanceof DOMException && e.name === 'AbortError')) return
                setBikes(null)
            }
            try {
                const res = await fetch('/api/plan', { signal: controller.signal })
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                const json = (await res.json()) as SignalPlan
                if (cancelled) return
                setPlan(json)
            } catch (e) {
                if (cancelled || (e instanceof DOMException && e.name === 'AbortError')) return
                setPlan(null)
            }
        }

        poll()
        const id = setInterval(poll, POLL_MS)
        return () => {
            cancelled = true
            clearInterval(id)
            controller?.abort()
        }
    }, [])

    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), CLOCK_MS)
        return () => clearInterval(id)
    }, [])

    const serverNow = now + clockOffset
    const derived = Object.values(data)
        .map(entry => derive(entry, serverNow, plan?.override?.green_windows_ticks ?? null)) 
        .sort((a, b) => a.view.id - b.view.id)

    return (
        <section className="live">
            <header className="live-header">
                <h2>Corridor live view</h2>
                <span className={`pill ${error ? 'pill-bad' : lastOk ? 'pill-ok' : ''}`}>
                    {error
                        ? <>Server unreachable ({error})</>
                        : lastOk
                            ? <>Connected · polled {fmt(Math.max(0, now - lastOk) / 1000)} ago</>
                            : <>Connecting…</>}
                </span>
            </header>

            {derived.length === 0
                ? <p className="muted empty">
                    {error ? 'No data: is the server running (node cloud_server/server.js)?'
                           : 'Waiting for the first intersection to report…'}
                  </p>
                : <>
                    <TrafficView intersections={derived.map(d => d.view)} trip={tripView(bikes, serverNow)} />
                    <BikePanel bikes={bikes} serverNow={serverNow} />
                    <div className="cards">
                        {derived.map(d => <IntersectionCard key={d.view.id} d={d} />)}
                    </div>
                  </>}

            <SignalPlanPanel plan={plan} defaults={derived.find(d => d.defaults)?.defaults} onChange={setPlan} />
        </section>
    )
}
