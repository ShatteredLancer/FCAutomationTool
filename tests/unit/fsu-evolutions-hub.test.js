import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../FSU_mod/【FSU】EAFC FUT WEB 增强器-26.09_mod.user.js', import.meta.url), 'utf8');
const start = source.indexOf('const UTAcademyHubViewController_onRequestHubDataComplete');
const end = source.indexOf('const UTAcademyClubSearchView_init', start);
if (start < 0 || end <= start) throw new Error('Missing FSU Evolutions hub hooks');

function hub() {
  class Controller {}
  class View {}
  const complete = vi.fn();
  Controller.prototype.onRequestHubDataComplete = complete;
  const generate = vi.fn((slot, currency) => ({
    getRootElement: () => ({}),
    coins: slot.coins > 0 && currency.coinsEnabled ? slot.coins : 0,
    points: slot.points > 0 && currency.pointsEnabled ? slot.points : 0,
  }));
  View.prototype.generateSlot = generate;
  vm.runInNewContext(source.slice(start, end), {
    UTAcademyHubViewController: Controller, UTAcademyHubView: View,
    AcademySlotState: { NOT_STARTED: 0 }, info: { evolutions: { new: [] }, academy: [] },
    _: { find: () => undefined, orderBy: slots => slots.slice().sort((a, b) => a.endTime - b.endTime) },
  });
  return { controller: new Controller(), view: new View(), complete, generate };
}

it.each([[true, false], [false, true], [true, true], [false, false]])(
  'preserves the EA currency switches (coins %s, points %s) on a mixed Evolutions page', (coinsEnabled, pointsEnabled) => {
    const { view, generate } = hub();
    const currency = { coinsEnabled, pointsEnabled };
    const slots = [{ id: 1 }, { id: 2, coins: 5000 }, { id: 3, points: 100 }];
    const tiles = slots.map(slot => view.generateSlot(slot, currency));
    expect(tiles.map(({ coins, points }) => [coins, points])).toEqual([
      [0, 0], [coinsEnabled ? 5000 : 0, 0], [0, pointsEnabled ? 100 : 0],
    ]);
    expect(generate.mock.calls.map(args => args[1])).toEqual(slots.map(() => currency));
    expect(generate.mock.instances.every(receiver => receiver === view)).toBe(true);
  });

it('hands a failed hub read back to EA even when the response has no data', () => {
  const { controller, complete } = hub();
  const observer = {}, failure = Object.freeze({ success: false, status: 503 });
  controller.onRequestHubDataComplete(observer, failure);
  expect(complete).toHaveBeenCalledExactlyOnceWith(observer, failure);
  expect(complete.mock.instances[0]).toBe(controller);
});

it('still sorts the slots on a successful hub read', () => {
  const { controller, complete } = hub();
  const response = { success: true, data: { slots: [{ endTime: 2 }, { endTime: 1 }] } };
  const observer = {};
  controller.onRequestHubDataComplete(observer, response);
  expect(complete).toHaveBeenCalledExactlyOnceWith(observer, response);
  expect(response.data.slots.map(slot => slot.endTime)).toEqual([1, 2]);
});
