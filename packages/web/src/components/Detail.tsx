import { useEffect, useState } from 'react';
import type { DecodedTrace } from '@swgc/core';
import { getJson, type FlightDetail } from '../state/api.ts';
import {
  CLASS_LABELS,
  formatDate,
  formatDistance,
  formatDuration,
  formatHeight,
  formatLocalTime,
  launchLabel,
  type Units,
} from '../state/format.ts';
import type { TraceStore } from '../state/traces.ts';
import { Profile } from './Profile.tsx';

export interface DetailProps {
  uuid: string;
  anonymise: boolean;
  units: Units;
  store: TraceStore;
  maxPerRequest: readonly number[];
  onClose: () => void;
}

/** The pinned flight: identity, how its heights were established, and its vertical profile. */
export function Detail({ uuid, anonymise, units, store, maxPerRequest, onClose }: DetailProps) {
  const [detail, setDetail] = useState<FlightDetail | null>(null);
  const [trace, setTrace] = useState<DecodedTrace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingTrace, setLoadingTrace] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setTrace(null);
    setError(null);
    setLoadingTrace(true);
    getJson<FlightDetail>(
      `/api/flights/${encodeURIComponent(uuid)}${anonymise ? '?anonymise=true' : ''}`,
      controller.signal,
    )
      .then(async (d) => {
        setDetail(d);
        if (!d.trace) return;
        const traces = await store.load(
          [{ uuid, derivedAt: d.trace.derivedAt }],
          0,
          maxPerRequest,
          controller.signal,
        );
        setTrace(traces.get(uuid) ?? null);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTrace(false);
      });
    return () => controller.abort();
  }, [uuid, anonymise, store, maxPerRequest]);

  const registration = detail?.aircraft?.registration ?? detail?.registrationRaw ?? 'Flight';
  const t = detail?.trace;
  const td = detail?.traceDetail;
  const rejected = td?.parseWarnings.find((w) => w.code === 'implausible-datum');

  return (
    <article className="detail" aria-label={`Flight ${registration}`}>
      <header className="detail-head">
        <div>
          <h2>{registration}</h2>
          <div className="muted">
            {detail?.aircraft?.type ?? detail?.typeRaw ?? ''}
            {detail?.aircraft?.class ? ` · ${CLASS_LABELS[detail.aircraft.class]}` : ''}
          </div>
        </div>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose} aria-label="Close flight detail">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.5" fill="none" />
          </svg>
        </button>
      </header>
      {error && (
        <p className="error" style={{ padding: '0 12px' }}>
          {error}
        </p>
      )}
      {detail && (
        <dl className="facts">
          <dt>Date</dt>
          <dd>{formatDate(detail.date)}</dd>
          <dt>Times</dt>
          <dd>
            {detail.startTime ?? '—'} – {detail.landTime ?? '—'} (
            {formatDuration(detail.durationMin)})
          </dd>
          <dt>P1</dt>
          <dd>
            {detail.p1?.name ?? '—'}
            {detail.p1?.isInstructor ? ' (instructor)' : ''}
          </dd>
          <dt>P2</dt>
          <dd>{detail.p2?.name ?? '—'}</dd>
          <dt>Launch</dt>
          <dd>{launchLabel(detail.launchMethod)}</dd>
          <dt>Departure</dt>
          <dd>
            {detail.departureSite ?? '—'}
            {detail.arrivalSite && detail.arrivalSite !== detail.departureSite
              ? ` → ${detail.arrivalSite}`
              : ''}
          </dd>
          <dt>Training</dt>
          <dd>
            {detail.training.value === null ? 'Unknown' : detail.training.value ? 'Yes' : 'No'}
            {detail.training.source === 'override'
              ? ' (set by hand)'
              : detail.training.confidence
                ? ` (${detail.training.confidence} confidence)`
                : ''}
            {detail.trainingRule.reason && detail.training.source !== 'override' && (
              <div className="muted">{detail.trainingRule.reason}</div>
            )}
          </dd>
          {t && (
            <>
              <dt>Max height</dt>
              <dd>
                {t.calibrated ? `${formatHeight(t.maxAltAglFieldM, 'aal', units)} · ` : ''}
                {formatHeight(t.maxAltAmslM, 'amsl', units)}
              </dd>
              <dt>Ground datum</dt>
              <dd>
                {t.calibrated
                  ? `Measured on the airfield (${td?.onFieldFixCount ?? '—'} fixes)`
                  : rejected
                    ? 'Rejected as implausible'
                    : 'Not measured'}
              </dd>
            </>
          )}
          {detail.approach && (
            <>
              <dt>Closest pass</dt>
              <dd>
                {formatDistance(detail.approach.distM)} at{' '}
                {formatLocalTime(Date.parse(detail.approach.time) / 1000)}
              </dd>
            </>
          )}
        </dl>
      )}
      {rejected && (
        <p className="note" style={{ margin: '10px 12px 0' }}>
          {rejected.message}
        </p>
      )}
      {detail && (
        <Profile
          trace={trace}
          calibrated={t?.calibrated ?? false}
          units={units}
          loading={loadingTrace}
        />
      )}
    </article>
  );
}
