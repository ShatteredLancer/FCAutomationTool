import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../FSU_mod/【FSU】EAFC FUT WEB 增强器-26.09_mod.user.js', import.meta.url), 'utf8');
const start = source.indexOf('const nativeAcademyRequestHub');
const end = source.indexOf('const UTAcademyClubSearchView_init', start);
if (start < 0 || end <= start) throw new Error('Missing FSU Evolutions hub hooks');

function hub() {
  class Model {}
  class Controller {}
  class View {}
  const complete = vi.fn();
  const requestHub = vi.fn();
  Model.prototype.requestHub = requestHub;
  Controller.prototype.viewWillDisappear = vi.fn();
  Controller.prototype.setActiveTab = function(tab) {
    this.viewmodel.activeTab = tab;
    this.viewmodel.searchCriteria.categoryId = tab;
    if (tab === -1) this.viewmodel.searchCriteria.slotStatus = 'STARTED';
  };
  Controller.prototype.onRequestHubDataComplete = complete;
  const generate = vi.fn((slot, currency) => ({
    getRootElement: () => ({}),
    coins: slot.coins > 0 && currency.coinsEnabled ? slot.coins : 0,
    points: slot.points > 0 && currency.pointsEnabled ? slot.points : 0,
  }));
  View.prototype.generateSlot = generate;
  vm.runInNewContext(source.slice(start, end), {
    UTAcademyHubViewController: Controller, UTAcademyHubView: View, UTAcademyViewModel: Model,
    AcademyDisplayGroup: { SLOTTED: -1 }, AcademySlotState: { NOT_STARTED: 0, STARTED: 'STARTED' },
    info: { evolutions: { new: [] }, academy: [] },
    _: { find: () => undefined, orderBy: slots => slots.slice().sort((a, b) => a.endTime - b.endTime) },
  });
  const controller = new Controller();
  controller.viewmodel = new Model();
  controller.viewmodel.searchCriteria = {};
  return { controller, view: new View(), model: controller.viewmodel, complete, generate, requestHub };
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

it.each([[true, false, 1], [true, true, 0], [false, false, 0]])(
  'expires the hub cache only for an outstanding refresh (required %s, expired %s)', (required, expired, resets) => {
    const { model, requestHub } = hub();
    const repo = { requiresHubCall: required, isCacheExpired: () => expired, setCacheTimestamp: vi.fn() };
    model.service = { academyDAO: { academyRepo: repo } };
    const receipt = {};
    requestHub.mockReturnValue(receipt);
    expect(model.requestHub(model.searchCriteria, false)).toBe(receipt);
    expect(requestHub).toHaveBeenCalledExactlyOnceWith(model.searchCriteria, false);
    expect(requestHub.mock.instances[0]).toBe(model);
    expect(repo.setCacheTimestamp).toHaveBeenCalledTimes(resets);
    if (resets) expect(repo.setCacheTimestamp).toHaveBeenCalledWith(0);
    expect(repo.requiresHubCall).toBe(required);
  });

function categoryRefresh() {
  const { controller, model, complete } = hub();
  const read = { observe: vi.fn(), unobserve: vi.fn() };
  model.searchSlotsByCategory = vi.fn(() => read);
  controller.handleNotifications = vi.fn();
  controller.setupTabs = vi.fn();
  controller.setActiveTab(-1);
  controller.setActiveTab(11);
  const hubData = { slots: [{ id: 100 }], categories: [{ id: 11 }], disabledSlotIds: [77], isFull: true };
  model.getCategories = () => hubData.categories;
  controller.onRequestHubDataComplete({}, { success: true, data: hubData });
  return { controller, model, complete, read, hubData, deliver: result => read.observe.mock.calls[0][1](read, result) };
}

it('shows the selected category when the post-enrollment hub response contains active slots', () => {
  const { controller, model, complete, read, hubData, deliver } = categoryRefresh();
  expect(model.searchSlotsByCategory).toHaveBeenCalledExactlyOnceWith({ categoryId: 11, slotStatus: 0 });
  expect(complete).not.toHaveBeenCalled();
  expect(controller.handleNotifications).toHaveBeenCalledExactlyOnceWith(hubData);
  expect(controller.setupTabs).toHaveBeenCalledExactlyOnceWith(hubData.categories);
  deliver({ success: true, data: { slots: [{ id: 101 }], isFull: false } });
  expect(complete).toHaveBeenCalledExactlyOnceWith(read, {
    success: true, data: { slots: [{ id: 101 }], isFull: false },
  });
  expect(hubData.slots).toEqual([{ id: 100 }]);
  expect(complete.mock.instances[0]).toBe(controller);
  controller.setActiveTab(-1);
  expect(model.searchCriteria.slotStatus).toBe('STARTED');
});

it('hands the selected category failure to EA and releases its observer', () => {
  const { controller, complete, read, deliver } = categoryRefresh();
  const failure = { success: false, status: 503 };
  deliver(failure);
  expect(read.unobserve).toHaveBeenCalledWith(controller);
  expect(complete).toHaveBeenCalledExactlyOnceWith(read, failure);
});

it.each(['switch tabs and come back', 'leave the hub'])('ignores late category results after %s', action => {
  const { controller, complete, read, deliver } = categoryRefresh();
  if (action === 'leave the hub') controller.viewWillDisappear();
  else {
    controller.setActiveTab(12);
    controller.setActiveTab(11);
  }
  deliver({ success: true, data: { slots: [], isFull: true } });
  expect(read.unobserve).toHaveBeenCalledWith(controller);
  expect(complete).not.toHaveBeenCalled();
});

it('switches between My Evolutions, Training Camp and Rewards after enrollment with a full cache', () => {
  const { controller, model, complete, requestHub } = hub();
  const repo = { requiresHubCall: true, expired: false, isCacheExpired() { return this.expired; },
    setCacheTimestamp() { this.expired = true; } };
  model.service = { academyDAO: { academyRepo: repo } };
  const applied = { id: 71, name: 'Applied Evo' };
  const offers = new Map([[11, { id: 72, name: 'Training offer' }], [12, { id: 73, name: 'Reward offer' }]]);
  const categories = [...offers.keys()].map(id => ({ id }));
  const freshHubRead = vi.fn();
  requestHub.mockImplementation(() => {
    if (repo.expired) {
      freshHubRead();
      repo.requiresHubCall = false;
      repo.expired = false;
    }
    return { success: true, data: { categories, slots: [applied] } };
  });
  let rendered;
  complete.mockImplementation((_read, response) => { rendered = response.data.slots.map(slot => slot.name); });
  function select(tab) {
    controller.setActiveTab(tab);
    const { slotStatus, categoryId } = model.searchCriteria;
    const slots = slotStatus === 'STARTED' ? [applied] : [offers.get(categoryId)];
    const result = repo.requiresHubCall ? model.requestHub(model.searchCriteria) : { success: true, data: { slots } };
    controller.onRequestHubDataComplete({}, result);
    return [model.activeTab, ...rendered];
  }
  expect([-1, 11, 12, 11, -1, 12].map(select)).toEqual([
    [-1, 'Applied Evo'], [11, 'Training offer'], [12, 'Reward offer'],
    [11, 'Training offer'], [-1, 'Applied Evo'], [12, 'Reward offer'],
  ]);
  expect(freshHubRead).toHaveBeenCalledTimes(1);
});
