import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { FilterPanel } from '../src/components/FilterPanel.tsx';
import { FlightList } from '../src/components/FlightList.tsx';
import { ModeBar } from '../src/components/ModeBar.tsx';
import { useUrlState } from '../src/state/hooks.ts';
import { emptyFilters } from '../src/state/url.ts';
import { makeFlight, META } from './fixtures.ts';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const modeBar = (count: number, onMode = vi.fn()) =>
  render(
    <ModeBar
      count={count}
      shown={count > 30 ? 'density' : 'traces'}
      mode="auto"
      density="accumulate"
      colour="launch"
      loading={false}
      onMode={onMode}
      onDensity={vi.fn()}
      onColour={vi.fn()}
    />,
  );

describe('ModeBar', () => {
  it('says what is shown and why', () => {
    modeBar(412);
    expect(screen.getByRole('status').textContent).toBe('Showing density — 412 flights match');
  });

  it('warns before switching 412 flights to individual traces', () => {
    const onMode = vi.fn();
    modeBar(412, onMode);
    fireEvent.click(screen.getByRole('button', { name: 'Traces' }));
    expect(onMode).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/412 overlapping traces/);
    fireEvent.click(screen.getByRole('button', { name: 'Show traces anyway' }));
    expect(onMode).toHaveBeenCalledWith('traces');
  });

  it('switches small sets straight away', () => {
    const onMode = vi.fn();
    modeBar(12, onMode);
    fireEvent.click(screen.getByRole('button', { name: 'Traces' }));
    expect(onMode).toHaveBeenCalledWith('traces');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('FlightList', () => {
  const flights = ['a', 'b', 'c'].map((uuid, i) =>
    makeFlight({
      uuid,
      aircraft: {
        id: i,
        registration: `G-AAA${uuid.toUpperCase()}`,
        type: 'K21',
        class: 'glider',
        seats: 2,
        isClub: true,
      },
    }),
  );

  it('says when a private registration is left out', () => {
    const f = makeFlight({ registrationRaw: null });
    render(
      <FlightList
        flights={[{ ...f, aircraft: { ...f.aircraft!, id: null, registration: null } }]}
        units="ft"
        colour="launch"
        hovered={null}
        pinned={null}
        onHover={vi.fn()}
        onPin={vi.fn()}
      />,
    );
    expect(screen.getByRole('option').textContent).toContain('Private aircraft · Twin III');
  });

  it('moves with the arrow keys and pins with Enter', () => {
    const onPin = vi.fn();
    const onHover = vi.fn();
    render(
      <FlightList
        flights={flights}
        units="ft"
        colour="launch"
        hovered={null}
        pinned={null}
        onHover={onHover}
        onPin={onPin}
      />,
    );
    const list = screen.getByRole('listbox', { name: 'Flights' });
    list.focus();
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(list.getAttribute('aria-activedescendant')).toBe('flight-b');
    expect(onHover).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onPin).toHaveBeenCalledWith('b');
    fireEvent.keyDown(list, { key: 'End' });
    fireEvent.keyDown(list, { key: ' ' });
    expect(onPin).toHaveBeenLastCalledWith('c');
  });

  it('labels every height with its datum', () => {
    render(
      <FlightList
        flights={[
          flights[0]!,
          makeFlight({ uuid: 'u', trace: { ...flights[0]!.trace!, calibrated: false } }),
        ]}
        units="ft"
        colour="launch"
        hovered={null}
        pinned="a"
        onHover={vi.fn()}
        onPin={vi.fn()}
      />,
    );
    const options = screen.getAllByRole('option');
    expect(options[0]!.textContent).toMatch(/1,330 ft aal/);
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    expect(options[1]!.textContent).toMatch(/1,410 ft amsl/);
  });
});

describe('FilterPanel', () => {
  it('reports class changes and converts heights typed in feet to metres', () => {
    const onChange = vi.fn();
    render(
      <FilterPanel
        filters={{
          ...emptyFilters(),
          classes: ['glider'],
          near: { lat: 51.7, lon: -2.8 },
          datum: 'field',
        }}
        meta={META}
        units="ft"
        onChange={onChange}
        picking={false}
        onTogglePicking={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /Tug/ }));
    expect(onChange).toHaveBeenLastCalledWith({ classes: ['glider', 'tug'] });

    fireEvent.change(screen.getByLabelText(/At or below \(ft aal/), { target: { value: '500' } });
    expect(onChange.mock.lastCall![0].ceilingM).toBeCloseTo(152.4, 6);
  });
});

describe('useUrlState', () => {
  it('writes every change to the URL and pushes pins onto history', () => {
    const { result } = renderHook(() => useUrlState());
    const before = window.history.length;
    act(() =>
      result.current.update((s) => ({ ...s, filters: { ...s.filters, classes: ['tug'] } })),
    );
    expect(window.location.search).toContain('class=tug');
    expect(window.history.length).toBe(before);
    act(() =>
      result.current.update((s) => ({ ...s, ui: { ...s.ui, pin: 'f-9' } }), { push: true }),
    );
    expect(window.location.search).toContain('pin=f-9');
    expect(window.history.length).toBe(before + 1);
    expect(result.current.state.filters.classes).toEqual(['tug']);
  });
});
