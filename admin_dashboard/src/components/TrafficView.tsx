export type Lamp = 'red' | 'yellow' | 'green' | 'off'

export interface IntersectionView {
    id: number,
    online: boolean,
    state: string,            
    ped_request: boolean,    
    bike_present: boolean,   
    corridor_extension_s: number,      
    nano_silent: boolean, 
    via_lora: boolean, 
}

export interface TripView {
    progress: number,
    label: string,
}


const PHASE_LIGHTS: Record<string, { cross: Lamp, corridor: Lamp, bike: boolean }> = {
    START:        { cross: 'red',    corridor: 'red',   bike: false },
    RED_RED:      { cross: 'red',    corridor: 'red',   bike: false },
    GREEN_RED:    { cross: 'green',  corridor: 'red',   bike: false },
    YELLOW_RED:   { cross: 'yellow', corridor: 'red',   bike: false },
    RED_BROW:     { cross: 'red',    corridor: 'off',   bike: true },
    RED_GREEN:    { cross: 'red',    corridor: 'green', bike: false },
    RED_YELLOW:   { cross: 'red',    corridor: 'yellow', bike: false },
    PED_CROSSING: { cross: 'red',    corridor: 'red',   bike: false },
}
const DARK = { cross: 'off' as Lamp, corridor: 'off' as Lamp, bike: false }

const ROAD_TOP = 60 
const ROAD_H = 120
const CROSS_W = 120 
const CROSS_H = 240
const FIRST_X = 240  
const SPACING = 360 
const RIGHT_MARGIN = 180 
const LABEL_ROWS = 50 
const HOUSING_LONG = 60
const HOUSING_SHORT = 20
const BIKE_LANE_Y = ROAD_TOP + ROAD_H * 0.75   
const BIKE_AT_STOP_X = -26

const LIT: Record<Lamp, string> = { red: '#ef4444', yellow: '#facc15', green: '#22c55e', off: '#000' }
const UNLIT: Record<Lamp, string> = { red: '#3b1414', yellow: '#3b3410', green: '#11331c', off: '#000' }
const WHITE_LIT = '#f8fafc'
const WHITE_UNLIT = '#2a2a2a'
const BIKE_COLOR = '#7dd3fc'

function SignalHead({ x, y, vertical = false, active }: {
    x: number, y: number, vertical?: boolean, active: Lamp
}) {
    const w = vertical ? HOUSING_SHORT : HOUSING_LONG
    const h = vertical ? HOUSING_LONG : HOUSING_SHORT
    const lamps: Lamp[] = ['red', 'yellow', 'green']
    return (
        <g transform={`translate(${x}, ${y})`}>
            <rect width={w} height={h} rx={3} fill="#1c1c1c" stroke="#000" />
            {lamps.map((lamp, i) => {
                const along = 10 + i * 20
                const cx = vertical ? w / 2 : along
                const cy = vertical ? along : h / 2
                const on = lamp === active
                return (
                    <g key={lamp}>
                        {on && <circle cx={cx} cy={cy} r={10} fill={LIT[lamp]} opacity={0.3} />}
                        <circle cx={cx} cy={cy} r={6} fill={on ? LIT[lamp] : UNLIT[lamp]} />
                    </g>
                )
            })}
        </g>
    )
}

function BikeLamp({ x, y, on }: { x: number, y: number, on: boolean }) {
    return (
        <g transform={`translate(${x}, ${y})`}>
            <rect x={-10} y={-10} width={20} height={20} rx={3} fill="#1c1c1c" stroke="#000" />
            {on && <circle r={11} fill={WHITE_LIT} opacity={0.35} />}
            <circle r={6} fill={on ? WHITE_LIT : WHITE_UNLIT} />
        </g>
    )
}

function Bike({ x, y, estimated = false }: { x: number, y: number, estimated?: boolean }) {
    return (
        <g transform={`translate(${x}, ${y})`} stroke={BIKE_COLOR} strokeWidth={2} fill="none"
           strokeLinecap="round" strokeLinejoin="round" strokeDasharray={estimated ? '3 3' : undefined}
           opacity={estimated ? 0.75 : 1}>
            <circle cx={-10} cy={0} r={7} />
            <circle cx={10} cy={0} r={7} />
            <path d="M-10 0 L-4 -12 L8 -12 M-4 -12 L0 0 L-10 0 M0 0 L8 -12 L10 0 M8 -12 L6 -16 L11 -16" />
        </g>
    )
}

function Intersection({ view, x }: { view: IntersectionView, x: number }) {
    const { id, online, state, ped_request, bike_present, corridor_extension_s, nano_silent, via_lora } = view
    const known = online && !nano_silent
    const flashing = false;
    const lights = !known ? DARK : PHASE_LIGHTS[state] ?? PHASE_LIGHTS.START
    const scramble = known && state === 'PED_CROSSING'
    const extended = known && corridor_extension_s > 0
    const label = !online ? 'OFFLINE' : nano_silent ? 'NANO SILENT' : state

    return (
        <g transform={`translate(${x}, 0)`} opacity={online ? 1 : 0.45}>
            <rect width={CROSS_W} height={CROSS_H} fill="#444" />
            {/* corridor stop line, eastbound lane */}
            <line x1={-2} y1={ROAD_TOP + ROAD_H / 2} x2={-2} y2={ROAD_TOP + ROAD_H}
                  stroke="#e5e5e5" strokeWidth={3} />

            {scramble && (
                <g stroke="#f8fafc" strokeWidth={4} strokeDasharray="10 8" opacity={0.8}>
                    <line x1={8} y1={ROAD_TOP + 8} x2={CROSS_W - 8} y2={ROAD_TOP + ROAD_H - 8} />
                    <line x1={CROSS_W - 8} y1={ROAD_TOP + 8} x2={8} y2={ROAD_TOP + ROAD_H - 8} />
                </g>
            )}

            {extended && (
                <>
                    <rect x={-4} y={ROAD_TOP - 4} width={CROSS_W + 8} height={ROAD_H + 8} rx={10}
                          fill="none" stroke={LIT.green} strokeWidth={3} strokeDasharray="10 6" />
                    <g transform={`translate(${CROSS_W + 8}, 12)`}>
                        <rect width={110} height={26} rx={13} fill="#14532d" stroke={LIT.green} />
                        <text x={55} y={17} textAnchor="middle" fontSize={13} fill="#bbf7d0">
                            green +{corridor_extension_s.toFixed(1)} s
                        </text>
                    </g>
                </>
            )}

            {(flashing || (online && nano_silent)) && (
                <g transform={`translate(${CROSS_W + 8}, 12)`}>
                    <rect width={136} height={26} rx={13} fill="#450a0a" stroke={LIT.red} />
                    <text x={68} y={17} textAnchor="middle" fontSize={13} fill="#fecaca">
                        {!nano_silent && 'controller silent'}
                    </text>
                </g>
            )}

            <g className={flashing ? 'blink' : undefined}>
                <SignalHead x={0} y={ROAD_TOP + 30} vertical active={lights.corridor} />
                <SignalHead x={CROSS_W - HOUSING_SHORT} y={ROAD_TOP + 30} vertical active={lights.corridor} />
                <BikeLamp x={HOUSING_SHORT / 2} y={ROAD_TOP + 30 + HOUSING_LONG + 14} on={lights.bike} />
t                <SignalHead x={(CROSS_W - HOUSING_LONG) / 2} y={ROAD_TOP} active={lights.cross} />
                <SignalHead x={(CROSS_W - HOUSING_LONG) / 2} y={ROAD_TOP + ROAD_H - HOUSING_SHORT} active={lights.cross} />
            </g>

            <rect x={CROSS_W + 2} y={BIKE_LANE_Y - 6} width={8} height={12} rx={2} fill="#a3a3a3" />
            {known && bike_present && (
                <>
                    <line x1={CROSS_W} y1={BIKE_LANE_Y} x2={BIKE_AT_STOP_X + 18} y2={BIKE_LANE_Y}
                          stroke="#fca5a5" strokeWidth={1.5} strokeDasharray="3 4" opacity={0.8} />
                    <Bike x={BIKE_AT_STOP_X} y={BIKE_LANE_Y} />
                    <text x={BIKE_AT_STOP_X} y={BIKE_LANE_Y - 22} textAnchor="middle" fontSize={11} fill={BIKE_COLOR}>
                        detected
                    </text>
                </>
            )}

            {known && ped_request && (
                <g transform={`translate(${CROSS_W + 8}, ${CROSS_H - 38})`}>
                    <rect width={136} height={26} rx={13} fill="#3b2f0b" stroke="#facc15" />
                    <text x={68} y={17} textAnchor="middle" fontSize={13} fill="#fde68a">
                        pedestrian waiting
                    </text>
                </g>
            )}

            <text x={CROSS_W / 2} y={CROSS_H + 22} textAnchor="middle" fontSize={14} fontWeight={600} fill="currentColor">
                Intersection {id}
            </text>
            <text x={CROSS_W / 2} y={CROSS_H + 40} textAnchor="middle" fontSize={12} fill="currentColor" opacity={0.7}>
                {label}{online && via_lora && ' · via LoRa'}
            </text>
        </g>
    )
}

export function TrafficView({ intersections, trip }: { intersections: IntersectionView[], trip: TripView | null }) {
    const count = Math.max(intersections.length, 1)
    const viewW = FIRST_X + (count - 1) * SPACING + CROSS_W + RIGHT_MARGIN
    const viewH = CROSS_H + LABEL_ROWS

    return (
        <svg viewBox={`0 0 ${viewW} ${viewH}`} width="100%" style={{ maxWidth: viewW }}
             role="img" aria-label="Live corridor traffic view">
            <rect width={viewW} height={CROSS_H} rx={12} fill="#1e2a1e" />
            <rect y={ROAD_TOP} width={viewW} height={ROAD_H} fill="#444" />
            <line x1={0} y1={ROAD_TOP + ROAD_H / 2} x2={viewW} y2={ROAD_TOP + ROAD_H / 2}
                  stroke="#facc15" strokeDasharray="8 6" />
            <text x={12} y={ROAD_TOP + 20} fontSize={12} fill="#aaa">corridor →</text>

            {intersections.map((it, i) => (
                <Intersection key={it.id} x={FIRST_X + i * SPACING} view={it} />
            ))}

            {trip && intersections.length >= 2 && (() => {
                const x = FIRST_X + BIKE_AT_STOP_X + Math.min(Math.max(trip.progress, 0), 1) * SPACING
                return (
                    <g>
                        <Bike x={x} y={BIKE_LANE_Y} estimated />
                        <text x={x} y={BIKE_LANE_Y - 22} textAnchor="middle" fontSize={11} fill={BIKE_COLOR}>
                            {trip.label}
                        </text>
                    </g>
                )
            })()}
        </svg>
    )
}
