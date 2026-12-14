import { MatchClock } from './loop';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DialogueEntry } from '../core/index';
import { createMatchSimulation } from './match';
import { scenarioMatchDefinition } from '../campaign/scenario';
import { getScenario } from '../campaign/catalogue';
import { DialogueDirector, focusRing, parseDialogueSettings, serializeDialogueSettings } from './dialogue';
import type { DialogueTarget } from './dialogue';

const CAST = { maren: { name: 'Maren', portrait: 'art/portraits/maren.png' }, brand: { name: 'Captain Brand', portrait: 'art/portraits/brand.png' } };

let seq = 0;
beforeEach(() => { seq = 0; });
function entry(over: Partial<DialogueEntry> & { text?: string | string[] }): DialogueEntry {
  const texts = over.text === undefined ? ['Move up.'] : Array.isArray(over.text) ? over.text : [over.text];
  const { text: _text, ...rest } = over;
  return { seq: seq++, tick: 0, order: false, pause: false, target: null, lines: texts.map(t => ({ speaker: 'maren', text: t })), ...rest };
}

const quiet = (now: number) => ({ now });

function director(over: Partial<ConstructorParameters<typeof DialogueDirector>[0]> = {}): DialogueDirector {
  return new DialogueDirector({ canPause: true, pauseForOrders: true, cast: CAST, typingRate: Infinity, ...over });
}

describe('DialogueDirector', () => {
  it('pauses on an order until the player continues, then resumes', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Take the hunters to the blue ring.' })], quiet(100));
    expect(d.blocking).toBe(true);
    expect(d.view(100)).toMatchObject({ name: 'Maren', portrait: 'art/portraits/maren.png', shown: 'Take the hunters to the blue ring.', blocking: true });
    d.advance(103);
    expect(d.blocking).toBe(false);
    expect(d.view(103)).toBeNull();
  });

  it('walks a multi-line order one line per tap and resumes on the last', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: ['One.', 'Two.', 'Three.'] })], quiet(0));
    expect(d.view(0)).toMatchObject({ shown: 'One.', line: 1, lines: 3 });
    d.advance(1);
    expect(d.view(1)).toMatchObject({ shown: 'Two.', line: 2 });
    d.advance(2);
    expect(d.blocking).toBe(true);
    d.advance(3);
    expect(d.blocking).toBe(false);
  });

  it('shows chatter without pausing and lets it fade after a few seconds', () => {
    const d = director();
    d.receive([entry({ text: 'Quiet out here.' })], quiet(0));
    expect(d.blocking).toBe(false);
    expect(d.view(1)).toMatchObject({ shown: 'Quiet out here.', order: false, blocking: false });
    expect(d.view(30)).toBeNull();
  });

  it.each([
    ['pausing is switched off', { pauseForOrders: false }],
    ['the match cannot pause (online or a replay)', { canPause: false }],
  ])('shows an order without pausing when %s, and keeps it up longer than chatter', (_, over) => {
    const d = director(over);
    d.receive([entry({ order: true, pause: true, text: 'Hold the ford.' })], quiet(0));
    expect(d.blocking).toBe(false);
    expect(d.view(6)).toMatchObject({ shown: 'Hold the ford.', order: true, blocking: false });
    const chat = director(over);
    chat.receive([entry({ text: 'Hold the ford.' })], quiet(0));
    expect(chat.view(6)).toBeNull();
    expect(d.view(30)).toBeNull();
  });

  it('shows an order that is not marked to pause over play: it rings its target and stays up longer than chatter', () => {
    const d = director();
    const target: DialogueTarget = { regionId: 'mole' };
    d.receive([entry({ order: true, target, text: 'Boats are making for the mole.' })], quiet(0));
    expect(d.blocking).toBe(false);
    expect(d.update(2, false)).toBe(false);
    expect(d.focus()).toEqual(target);
    expect(d.view(6)).toMatchObject({ shown: 'Boats are making for the mole.', order: true, blocking: false });
    const chat = director();
    chat.receive([entry({ text: 'Boats are making for the mole.' })], quiet(0));
    expect(chat.view(6)).toBeNull();
    expect(d.view(30)).toBeNull();
    expect(d.pauses).toBe(0);
  });

  it('pauses for an order marked to pause even right after another pause', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true })], quiet(0));
    d.advance(1);
    d.receive([entry({ order: true, pause: true, text: 'Back to the ford!' })], quiet(2));
    expect(d.blocking).toBe(true);
  });

  it('shows an order not marked to pause over play even when it arrives during a pause or a hold-back', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'First.' })], quiet(0));
    d.receive([entry({ order: true, text: 'Boats on the mole.' })], quiet(0.5));
    d.advance(2);
    expect(d.view(2)).toMatchObject({ shown: 'Boats on the mole.', blocking: false });
    expect(d.blocking).toBe(false);
    const held = director();
    held.receive([entry({ order: true, pause: true, text: 'Hold.' })], { ...quiet(10), holding: true });
    held.receive([entry({ order: true, text: 'Riders on the road.' })], { ...quiet(10.2), holding: true });
    held.update(10.3, false);
    held.advance(12);
    expect(held.view(12)).toMatchObject({ shown: 'Riders on the road.', blocking: false });
    expect(held.pauses).toBe(1);
  });

  it('never pauses on any line when the match cannot pause, even ones marked to pause', () => {
    const d = director({ canPause: false });
    d.receive([entry({ order: true, pause: true })], quiet(0));
    expect(d.blocking).toBe(false);
  });

  it('plays orders said together one after another, in the same pause', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'First.' }), entry({ order: true, pause: true, text: 'Second.' })], quiet(0));
    expect(d.view(0)).toMatchObject({ shown: 'First.' });
    d.advance(1);
    expect(d.view(1)).toMatchObject({ shown: 'Second.', blocking: true });
    d.advance(2);
    expect(d.blocking).toBe(false);
  });

  it('lets a new line replace chatter at once', () => {
    const d = director();
    d.receive([entry({ text: 'Birds.' })], quiet(0));
    d.receive([entry({ order: true, pause: true, text: 'Move!' })], quiet(1));
    expect(d.view(1)).toMatchObject({ shown: 'Move!', blocking: true });
  });

  it('types a line out, and a first tap shows it whole before a second moves on', () => {
    const d = director({ typingRate: 10 });
    d.receive([entry({ order: true, pause: true, text: ['Twenty characters!!!', 'Next.'] })], quiet(0));
    expect(d.view(1)!.shown).toBe('Twenty cha');
    d.advance(1);
    expect(d.view(1.1)!.shown).toBe('Twenty characters!!!');
    d.advance(1.5);
    expect(d.view(1.5)!.line).toBe(2);
  });

  it('ignores a tap that comes right after a line is shown whole, so a double tap cannot skip it unread', () => {
    const d = director({ typingRate: 10 });
    d.receive([entry({ order: true, pause: true, text: ['Both companies stay here.', 'Next.'] })], quiet(0));
    d.advance(0.7);
    d.advance(0.85);
    expect(d.view(0.9)).toMatchObject({ shown: 'Both companies stay here.', line: 1, blocking: true });
    d.advance(1.2);
    expect(d.view(1.2)).toMatchObject({ line: 2 });
  });

  it('ignores a tap in the first moment an order box is up', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Hold the gate.' })], quiet(10));
    d.advance(10.1);
    expect(d.blocking).toBe(true);
    d.advance(10.5);
    expect(d.blocking).toBe(false);
  });

  it('holds a new order back while the player is mid-drag, and pauses as soon as they let go', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Pull back!' })], { ...quiet(10), holding: true });
    expect(d.blocking).toBe(false);
    expect(d.view(10)).toMatchObject({ shown: 'Pull back!', order: true, blocking: false });
    expect(d.update(10.6, true)).toBe(false);
    d.update(10.7, false);
    expect(d.blocking).toBe(true);
    expect(d.view(10.7)).toMatchObject({ shown: 'Pull back!', blocking: true });
    expect(d.pauses).toBe(1);
    d.advance(10.8);
    expect(d.blocking, 'a tap just after the pause opens is ignored').toBe(true);
    d.advance(12);
    expect(d.pausedSeconds(20)).toBeCloseTo(1.3);
  });

  it('pauses a held-back order at most a second and a half after it was said, even if the player keeps holding', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true })], { ...quiet(10), holding: true });
    expect(d.update(11.4, true)).toBe(false);
    expect(d.update(11.6, true)).toBe(true);
  });

  it('holds a chained order back past the moment after a pause closes while a press is held', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'First.' })], quiet(0));
    d.advance(1);
    d.receive([entry({ order: true, pause: true, text: 'Second.' })], quiet(1.1));
    expect(d.blocking).toBe(false);
    expect(d.view(1.2)).toMatchObject({ shown: 'Second.', order: true });
    expect(d.update(1.5, false)).toBe(false);
    expect(d.update(2.2, true)).toBe(false);
    expect(d.update(2.3, false)).toBe(true);
  });

  it('opens a chained order once the moment has passed when nobody presses', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true })], quiet(0));
    d.advance(1);
    d.receive([entry({ order: true, pause: true, text: 'Second.' })], quiet(1.1));
    expect(d.update(1.5, false)).toBe(false);
    expect(d.update(1.8, false)).toBe(true);
  });

  it('never pauses a held-back order once pausing is switched off', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Hold.' })], { ...quiet(10), holding: true });
    d.setPauseForOrders(false, 10.2);
    expect(d.update(10.5, false)).toBe(false);
    expect(d.update(12, true)).toBe(false);
    expect(d.pauses).toBe(0);
    expect(d.view(12)).toMatchObject({ shown: 'Hold.', order: true, blocking: false });
  });

  it('plays an order said while another is held back in the same pause', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'First.' })], { ...quiet(10), holding: true });
    d.receive([entry({ text: 'Birds.' }), entry({ order: true, pause: true, text: 'Second.' })], { ...quiet(10.2), holding: true });
    expect(d.view(10.2)).toMatchObject({ shown: 'First.' });
    d.update(10.4, false);
    d.advance(11);
    expect(d.view(11)).toMatchObject({ shown: 'Second.', blocking: true });
    d.advance(12);
    expect(d.blocking).toBe(false);
    expect(d.pauses).toBe(1);
  });

  it('ignores a tap just after the next order in the same pause comes up', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'First.' }), entry({ order: true, pause: true, text: 'Second.' })], quiet(0));
    d.advance(1);
    d.advance(1.1);
    expect(d.view(1.1)).toMatchObject({ shown: 'Second.', blocking: true });
  });

  it('does not pause again for an order it has already paused for', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Blow the bridge.' })], quiet(0));
    d.advance(2);
    d.receive([entry({ order: true, pause: true, text: 'Blow the bridge.' })], quiet(40));
    expect(d.update(41, false)).toBe(false);
    expect(d.view(41)).toMatchObject({ shown: 'Blow the bridge.', order: true, blocking: false });
    expect(d.pauses).toBe(1);
  });

  it('ignores a tap while an order is held back', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Hold.' })], { ...quiet(10), holding: true });
    d.advance(10.5);
    d.update(10.6, false);
    expect(d.view(10.6)).toMatchObject({ shown: 'Hold.', blocking: true });
  });

  it('does not pause again for any order that was played inside an earlier pause', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'First.' })], { ...quiet(10), holding: true });
    d.receive([entry({ order: true, pause: true, text: 'Second.' })], { ...quiet(10.2), holding: true });
    d.update(10.4, false);
    d.advance(11);
    d.advance(12);
    d.receive([entry({ order: true, pause: true, text: 'Second.' })], quiet(40));
    expect(d.update(41, false)).toBe(false);
  });

  it('still pauses for an order that was held back but never paused because pausing was switched off', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Hold.' })], { ...quiet(10), holding: true });
    d.setPauseForOrders(false, 10.2);
    d.setPauseForOrders(true, 20);
    d.receive([entry({ order: true, pause: true, text: 'Hold.' })], quiet(40));
    expect(d.blocking).toBe(true);
  });

  it('pauses for an order marked to pause even when the same words were shown before over play', () => {
    const d = director();
    d.receive([entry({ order: true, text: 'Watch the woods.' })], quiet(0));
    expect(d.blocking).toBe(false);
    d.receive([entry({ order: true, pause: true, text: 'Watch the woods.' })], quiet(60));
    expect(d.blocking).toBe(true);
  });

  it('counts the seconds spent paused and how many pauses there were', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true })], quiet(10));
    d.advance(13);
    d.receive([entry({ order: true, pause: true, text: 'Now the bridge.' })], quiet(40));
    expect(d.pausedSeconds(41)).toBeCloseTo(4);
    d.advance(42);
    expect(d.pausedSeconds(100)).toBeCloseTo(5);
    expect(d.pauses).toBe(2);
  });

  it('keeps the latest order’s target in focus until another order replaces it', () => {
    const d = director();
    const ring: DialogueTarget = { regionId: 'mark-one' };
    d.receive([entry({ order: true, pause: true, target: ring })], quiet(0));
    d.advance(1);
    d.receive([entry({ text: 'Birds.' })], quiet(5));
    expect(d.focus()).toEqual(ring);
    d.receive([entry({ order: true, pause: true })], quiet(20));
    expect(d.focus()).toBeNull();
  });

  it('lets the player out of an open pause by switching pausing off, and pauses again once it is back on', () => {
    const d = director();
    d.receive([entry({ order: true, pause: true, text: 'Hold.' })], quiet(0));
    d.setPauseForOrders(false, 2);
    expect(d.blocking).toBe(false);
    expect(d.view(2)).toMatchObject({ shown: 'Hold.', blocking: false });
    expect(d.pausedSeconds(50)).toBeCloseTo(2);
    d.setPauseForOrders(true, 50);
    d.receive([entry({ order: true, pause: true })], quiet(60));
    expect(d.blocking).toBe(true);
  });

  it('names a speaker missing from the cast by their id, without a portrait', () => {
    const d = director();
    d.receive([{ ...entry({}), lines: [{ speaker: 'runner', text: 'Go!' }] }], quiet(0));
    expect(d.view(0)).toMatchObject({ name: 'Runner', portrait: null });
  });
});

describe('focusRing', () => {
  const hunt = getScenario('hunt')!;
  const fresh = () => createMatchSimulation(scenarioMatchDefinition(hunt, 3, 'easy')).sim;

  it('rings a circular region on its own circle', () => {
    const sim = fresh();
    const region = sim.regions.find(r => r.id === 'lookout') as { pos: { x: number; y: number }; radius: number };
    expect(focusRing({ regionId: 'lookout' }, sim)).toEqual({ pos: region.pos, radius: region.radius });
  });

  // A long strip (Ridge's evacuation line) ringed by a circle round its diagonal spills off the map.
  it('outlines a rectangular region on its own rectangle', () => {
    const sim = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy')).sim;
    const region = sim.regions.find(r => r.id === 'exit')!;
    if (region.shape !== 'rect') throw new Error('Ridge exit is a rect region');
    expect(focusRing({ regionId: 'exit' }, sim)).toMatchObject({ pos: region.pos, rect: { width: region.width, height: region.height } });
  });

  it('rings a living authored unit where it stands, and nothing once it is gone', () => {
    const sim = fresh();
    const unit = sim.dots.find(d => d.entityId === 'tam')!;
    expect(focusRing({ entityId: 'tam' }, sim)!.pos).toEqual(unit.pos);
    sim.dots.splice(sim.dots.indexOf(unit), 1);
    expect(focusRing({ entityId: 'tam' }, sim)).toBeNull();
  });

  it('rings nothing for an id the map does not have', () => {
    expect(focusRing({ regionId: 'nowhere' }, fresh())).toBeNull();
  });
});

describe('dialogue settings', () => {
  it('pauses for orders unless the player turned it off, and survives a round trip', () => {
    expect(parseDialogueSettings(null).pauseForOrders).toBe(true);
    expect(parseDialogueSettings('garbage').pauseForOrders).toBe(true);
    expect(parseDialogueSettings(serializeDialogueSettings({ pauseForOrders: false })).pauseForOrders).toBe(false);
    expect(parseDialogueSettings(serializeDialogueSettings({ pauseForOrders: true })).pauseForOrders).toBe(true);
  });
});

it('keeps a partially typed line through the menu and resumes at the next character', () => {
  const clock = new MatchClock(true);
  const d = director({ typingRate: 4 });
  d.receive([entry({ text: 'Move up.' })], quiet(0));
  clock.setMenuOpen(true, 500);
  expect(d.view(clock.at(20000) / 1000)?.shown).toBe('Mo');
  clock.setMenuOpen(false, 21000);
  expect(d.view(clock.at(21250) / 1000)?.shown).toBe('Mov');
  expect(d.view(clock.at(30000) / 1000)).toBeNull();
});
