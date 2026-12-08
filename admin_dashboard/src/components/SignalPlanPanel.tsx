import { useState } from 'react'

export interface SignalPlan {
    override: { green_windows_ticks: [number, number], set_at: string } | null,  
    limits_ticks: [number, number], 
    tick_ms: number,
}

export function SignalPlanPanel({ plan, defaults, onChange }: {
    plan: SignalPlan | null      
    defaults: [number, number] | undefined, 
    onChange: (plan: SignalPlan) => void,
}) {
    const [cross, setCross] = useState('')
    const [corridor, setCorridor] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    if (!plan) return null

    const { tick_ms: tickMs, limits_ticks: [minTicks, maxTicks] } = plan
    const toSeconds = (ticks: number) => (ticks * tickMs) / 1000
    const toTicks = (text: string) => {
        const s = Number(text)
        return text.trim() !== '' && Number.isFinite(s) ? Math.round((s * 1000) / tickMs) : NaN
    }
    const inForce = plan.override?.green_windows_ticks ?? defaults
    const crossText = cross !== '' ? cross : inForce ? String(toSeconds(inForce[0])) : ''
    const corridorText = corridor !== '' ? corridor : inForce ? String(toSeconds(inForce[1])) : ''
    const crossTicks = toTicks(crossText)
    const corridorTicks = toTicks(corridorText)
    const inRange = (t: number) => Number.isInteger(t) && t >= minTicks && t <= maxTicks
    const valid = inRange(crossTicks) && inRange(corridorTicks)
    const edited = cross !== '' || corridor !== ''

    async function send(greens: [number, number] | null) {
        setBusy(true)
        setError(null)
        try {
            const res = await fetch('/api/plan', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ green_windows_ticks: greens }),
            })
            const json = await res.json()
            if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
            onChange(json as SignalPlan)
            setCross('')
            setCorridor('')
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
        } finally {
            setBusy(false)
        }
    }

    const since = plan.override
        ? new Date(plan.override.set_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : null
    const minS = toSeconds(minTicks)
    const maxS = toSeconds(maxTicks)

    return (
        <form className="plan-panel" onSubmit={e => { e.preventDefault(); if (valid) send([crossTicks, corridorTicks]) }}>
            <header>
                <h3>Signal plan</h3>
                <span className={`pill ${plan.override ? 'pill-warn' : ''}`}>
                    {plan.override ? <>Manual · since {since}</> : <>Nano defaults</>}
                </span>
            </header>

            <div className="plan-fields">
                <label>
                    Cross-street green
                    <span className="plan-input">
                        <input type="number" inputMode="decimal" min={minS} max={maxS} step={0.5}
                               value={crossText} onChange={e => setCross(e.target.value)} />
                        s
                    </span>
                </label>
                <label>
                    Corridor green
                    <span className="plan-input">
                        <input type="number" inputMode="decimal" min={minS} max={maxS} step={0.5}
                               value={corridorText} onChange={e => setCorridor(e.target.value)} />
                        s
                    </span>
                </label>
                <div className="plan-buttons">
                    <button type="submit" disabled={!valid || busy || (!edited && !!plan.override)}>
                        Apply to both intersections
                    </button>
                    <button type="button" disabled={!plan.override || busy} onClick={() => send(null)}>
                        Back to defaults
                    </button>
                </div>
            </div>

            {!valid && (crossText !== '' || corridorText !== '') && (
                <p className="plan-error">Each green must be {minS}–{maxS}&nbsp;s.</p>
            )}
            {error && <p className="plan-error">Not applied: {error}</p>}
            <p className="muted plan-note">
                Both intersections get the same greens, so the green wave keeps working; it can take a cycle to
                settle after a change. Green-wave and bike holds still add to the corridor green, and the Nanos cap
                every green at {maxS}&nbsp;s and go back to their own defaults if the server stops answering.
            </p>
        </form>
    )
}
