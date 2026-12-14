import { describe, expect, it } from 'vitest';
import { OVERWORLD } from '../campaign/overworld';
import { campaignMissionRoutes, scenarioEntry } from './campaign-entry';

const entry = (query: string) => scenarioEntry(new URLSearchParams(query));

describe('the ?scenario= deep link', () => {
  it('opens the named mission on its briefing', () => {
    expect(entry('?scenario=ridge')).toEqual({ id: 'ridge', briefing: true });
  });

  it('launches straight into the mission only when the briefing is explicitly skipped', () => {
    expect(entry('?scenario=castle&difficulty=hard&briefing=skip')).toEqual({ id: 'castle', briefing: false });
    expect(entry('?scenario=castle&briefing=show')).toEqual({ id: 'castle', briefing: true });
  });

  it('is not a scenario entry without the scenario parameter', () => {
    expect(entry('?campaign')).toBeUndefined();
  });
});

describe('a campaign mission\'s result-screen routes', () => {
  const routesFor = (id: string) => {
    const opened: (string | undefined)[] = [];
    return { opened, routes: campaignMissionRoutes(id, (selected) => opened.push(selected)) };
  };

  it('retries through the same mission\'s briefing on the campaign map', () => {
    const { opened, routes } = routesFor('ridge');
    routes.onRetry();
    expect(opened).toEqual(['ridge']);
  });

  it('goes on to the following mission\'s briefing', () => {
    const { opened, routes } = routesFor(OVERWORLD[1]!.id);
    routes.onNext!();
    expect(opened).toEqual([OVERWORLD[2]!.id]);
  });

  it('offers no next mission after the last one', () => {
    expect(routesFor(OVERWORLD[OVERWORLD.length - 1]!.id).routes.onNext).toBeUndefined();
  });

  it('quits back to the campaign map on the mission just played', () => {
    const { opened, routes } = routesFor('ridge');
    routes.onExit();
    expect(opened).toEqual(['ridge']);
  });
});
