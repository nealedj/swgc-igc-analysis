import { describeFilters, type EmptyState } from '../filters/describe.ts';
import type { Meta } from '../state/api.ts';
import type { Units } from '../state/format.ts';
import type { Filters, Segment } from '../state/url.ts';

export function Chips(props: {
  filters: Filters;
  meta: Meta | null;
  units: Units;
  gates: readonly Segment[];
  onChange: (patch: Partial<Filters>) => void;
  onReset: () => void;
}) {
  const active = describeFilters(props.filters, props.meta, props.units, props.gates);
  return (
    <div className="chips" aria-label="Active filters">
      {active.map((a) => (
        <span key={a.key} className="chip">
          {a.label}
          <button
            type="button"
            aria-label={`Remove filter: ${a.label}`}
            onClick={() => props.onChange(a.clear)}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M1.5 1.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        </span>
      ))}
      <button type="button" className="btn link" onClick={props.onReset}>
        Reset
      </button>
    </div>
  );
}

export function EmptyStateView(props: {
  state: EmptyState;
  onChange: (patch: Partial<Filters>) => void;
}) {
  return (
    <div className="empty" role="status">
      <p style={{ margin: 0 }}>{props.state.message}</p>
      <div className="actions">
        {props.state.actions.map((a) => (
          <button key={a.key} type="button" className="btn" onClick={() => props.onChange(a.clear)}>
            {a.clearLabel.charAt(0).toUpperCase() + a.clearLabel.slice(1)}
          </button>
        ))}
      </div>
    </div>
  );
}
