import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

// Exercise the actual entry wiring without starting the userscript or EA calls.
const source = readFileSync(new URL('../../src/fc27/production-entry.js', import.meta.url), 'utf8');
const start = source.indexOf('const galleryAssets = Object.freeze({');
const end = source.indexOf('// Presentation only:', start);
const assets = runInNewContext(`${source.slice(start, end)}; galleryAssets`, {
  unsafeWindow: { AssetLocationUtils: {
    FILTER: { LEAGUE: 'league', RARITY: 'rarity', CLUB: 'club' },
    getFilterImage: (kind, id) => `https://ea.test/${kind}/${id}.png`,
    getShellUri: (size, type, id, tier, guid) => `https://ea.test/shell/${size}/${type}/${id}/${tier}/${guid}.png`,
  }, ItemViewSize: { LARGE: 'large' }, ItemRatingTier: { BRONZE: 'bronze', SILVER: 'silver', GOLD: 'gold', NONE: 'none' },
  repositories: { TeamConfig: { getLeagues: () => [], getTeams: () => [{ id: 1, name: 'Arsenal' }, { id: 10, name: 'Premier League' }] },
    Rarity: { values: () => [{ id: 901 }], get: id => id === 404 ? null : ({ id, levels: false, getGuid: () => 'guid' }) } },
  services: { Localization: { localize: key => key === 'item.raretype901' ? 'Future Promo' : key } },
  factories: { DataProvider: { getLeagueDP: () => [{ id: 888, label: 'Néw Local League (NEW 1)' }] } } },
});

// Public FUT.GG Gallery client yR: Bundesliga=19, Frauen-Bundesliga=2215.
// 2221 is the NWSL emblem reported in the failing category screenshot.
it('shows Bundesliga and Frauen-Bundesliga emblems in the German category', () => {
  expect(assets.category('bundesliga', 'Bundesliga / Frauen-Bundesliga')).toEqual([
    'https://ea.test/league/19.png', 'https://ea.test/league/2215.png',
  ]);
  expect(assets.category('germany')).toEqual(assets.category('bundesliga'));
});

it('uses the German women league emblem in the Leagues overview too', () => {
  expect(assets.category('leagues')).toContain('https://ea.test/league/2215.png');
  expect(assets.category('leagues')).not.toContain('https://ea.test/league/2221.png');
});

it('keeps explicit league IDs separate and preserves other categories', () => {
  expect(assets.league(2221)).toBe('https://ea.test/league/2221.png');
  expect(assets.league(2215)).toBe('https://ea.test/league/2215.png');
  expect(assets.category('england')).toEqual([
    'https://ea.test/league/13.png', 'https://ea.test/league/2216.png',
  ]);
  expect(assets.category('unknown')).toEqual([]);
});

it('uses league icons for league sets before pools load, never a matching team name', () => {
  expect(assets.set('Premier League', { slug: 'leagues' }, { slug: 'premier-league' })).toEqual(['https://ea.test/league/13.png']);
  expect(assets.set('Frauen-Bundesliga', { slug: 'leagues' }, { slug: 'frauen-bundesliga' })).toEqual(['https://ea.test/league/2215.png']);
});

it.each([['NWSL', 'nwsl', 2221], ['MLS', 'mls', 39], ['ROSHN Saudi Pro League', 'roshn-saudi-pro-league', 350],
  ["Ligue 1 McDonald's", 'ligue-1-mcdonald-s', 16]])('resolves %s before any player pool is read', (name, slug, id) => {
  expect(assets.set(name, { slug: 'leagues' }, { slug })).toEqual([`https://ea.test/league/${id}.png`]);
});

it.each([['national-women-s-soccer-league', 2221], ['mls', 39], ['roshn-saudi-league', 350]])(
  'resolves the %s category emblem before any player pool is read', (slug, id) => {
    expect(assets.category(slug)).toEqual([`https://ea.test/league/${id}.png`]);
  });

it('uses the exact public badge team when a club name is not in loaded EA translations', () => {
  expect(assets.set('Angel City FC', { slug: 'national-women-s-soccer-league' }, {
    grades: [{ rewards: [{ type: 'item', teamEaId: 116311, itemCategory: 1, label: 'Angel City FC Badge' }] }],
  })).toEqual(['https://ea.test/club/116311.png']);
});

it.each([['icons', 12], ['ultimate-scream', 151], ['hall-of-fut', 10], ['potm', 42]])(
  'supplies a native card shell for %s without requiring a pool read', (slug, id) => {
    expect(assets.set(slug, { slug: 'rarities' }, { slug })).toContain(`https://ea.test/shell/large/1/${id}/none/guid.png`);
  });

it('uses Enhancer shell assets for the Rarities category overview', () => {
  const icons = assets.category('rarities', 'Rarities', [
    { name: 'Heroes', slug: 'heroes' }, { name: 'Holographics', slug: 'holographics' },
    { name: 'Heroes duplicate', slug: 'heroes' },
  ]);
  expect(Array.from(icons)).toEqual(['https://ea.test/shell/large/1/72/none/guid.png', 'https://ea.test/shell/large/1/12/none/guid.png']);
  expect(icons.every(value => value.startsWith('https://ea.test/shell/large/1/'))).toBe(true);
  expect(icons).not.toContain('https://ea.test/rarity/1.png');
  expect(Array.from(assets.category('rarities', 'Rarities'))).toEqual([]);
  expect(Array.from(assets.category('rarities', 'Rarities', [{ name: 'Future', conditions: { rareflags: [180] } }])) )
    .toEqual(['https://ea.test/shell/large/1/180/none/guid.png']);
});

it('uses bronze, silver and gold native shells for Starter Set', () => {
  expect(assets.set('Starter Set', { slug: 'rarities' }, { slug: 'starter-set' })).toEqual(
    ['bronze', 'silver', 'gold'].map(tier => `https://ea.test/shell/large/1/1/${tier}/guid.png`));
});

it('preserves club sets and uses rarity icons for rarity sets', () => {
  expect(assets.set('Arsenal', { slug: 'england' }, { slug: 'arsenal' })).toEqual(['https://ea.test/club/1.png']);
  expect(assets.set('Heroes', { slug: 'rarities' }, { slug: 'heroes' })).toEqual(['https://ea.test/shell/large/1/72/none/guid.png']);
  expect(assets.set('Holographics', { slug: 'rarities' }, { slug: 'holographics' })).toEqual(['https://ea.test/shell/large/1/12/none/guid.png']);
});

it('resolves new league sets from a uniform loaded pool and leaves unknown/mixed sets as text', () => {
  const category = { slug: 'leagues' }, set = { slug: 'new-league' };
  expect(assets.set('New League', category, set, [{ leagueEaId: 999, clubEaId: 1 }, { leagueEaId: 999, clubEaId: 2 }]))
    .toEqual(['https://ea.test/league/999.png']);
  expect(assets.set('New League', category, set, [{ leagueEaId: 999, clubEaId: 1 }, { leagueEaId: 13, clubEaId: 2 }])).toEqual([]);
  expect(assets.set('New League', category, set)).toEqual([]);
  expect(assets.set('New Local League', category, { slug: 'new-local-league' })).toEqual(['https://ea.test/league/888.png']);
});

it('uses public condition IDs and falls back to text for missing EA rarity definitions', () => {
  expect(assets.set('Localized league', { slug: 'leagues' }, { conditions: { leagues: [777] } })).toEqual(['https://ea.test/league/777.png']);
  expect(assets.set('Unknown rarity', { slug: 'rarities' }, { conditions: { rareflags: [404] } })).toEqual([]);
});

it('loads missing shell GUIDs from EA public season content once and retries a failed read after five minutes', async () => {
  const season = '27A3C9F1-6B2E-4D7A-8C1F-2E9B5A4D6C7E/2027/fut/items/images/backgrounds/itemBGs/';
  const base = 'https://www.ea.com/ea-sports-fc/ultimate-team/web-app/content/';
  const requests = [];
  let now = 1;
  const cold = runInNewContext(`${source.slice(start, end)}; galleryAssets`, {
    Date: { now: () => now },
    unsafeWindow: { ItemViewSize: { LARGE: 3 }, ItemRatingTier: { NONE: 0 }, AssetLocationUtils: {
      getRarityFileUri: () => season + 'futcompitemraritytunables.json',
      getShellUri: (_size, type, id, tier, guid) => `${season}${guid}/cards_bg_e_${type}_${id}_${tier}.png`,
    }, fetch: async (url, options) => {
      requests.push([url, options]);
      return { ok: requests.length > 1, json: async () => ({ rarities: [{ id: 17, levels: false, guid: 'ea-guid' }] }) };
    } },
  });
  expect(cold.loadMissingRarities()).toBeNull();
  expect(cold.rarity(17)).toBe('');
  const first = cold.loadMissingRarities();
  expect(cold.loadMissingRarities()).toBe(first);
  expect(await first).toBe(false);
  expect(cold.loadMissingRarities()).toBeNull();
  now += 300000;
  expect(await cold.loadMissingRarities()).toBe(true);
  expect(requests).toEqual(Array(2).fill([base + season + 'futcompitemraritytunables.json', { credentials: 'omit', redirect: 'error' }]));
  expect(cold.rarity(17)).toBe(base + season + 'ea-guid/cards_bg_e_1_17_0.png');
  expect(cold.loadMissingRarities()).toBeNull();
});

it.each([['Liga Portugal', 'liga-portugal', 'portugal', 308], ['Trendyol Süper Lig', 'trendyol-super-lig', 'turkey', 68],
  ['Liga BBVA MX', 'liga-bbva-mx', 'mexico', 341]])('resolves %s on both homepages and in Leagues before sync', (name, slug, fallbackSlug, id) => {
  const urls = [`https://ea.test/league/${id}.png`];
  expect(assets.category(slug, name)).toEqual(urls);
  expect(assets.category(fallbackSlug, name)).toEqual(urls);
  expect(assets.set(name, { slug: 'leagues' }, { slug })).toEqual(urls);
});

it('resolves future categories from a sibling Leagues set or the EA league directory', () => {
  expect(assets.category('region', 'New Division', [], [{ name: 'New Division', slug: 'new-division', conditions: { leagues: [999] } }]))
    .toEqual(['https://ea.test/league/999.png']);
  expect(assets.category('new-local-league', 'New Local League')).toEqual(['https://ea.test/league/888.png']);
});

it('uses the three published Barclaysmen shells on a cold open', () => {
  expect(assets.set('Barclaysmen', { slug: 'rarities' }, { slug: 'barclaysmen' })).toEqual(
    [17, 18, 21].map(id => `https://ea.test/shell/large/1/${id}/none/guid.png`));
});

it('resolves future rarity sets from the EA name or distinct rarity IDs in a mixed pool', () => {
  const category = { slug: 'rarities' };
  expect(assets.set('Future Promo', category, { slug: 'future-promo' })).toEqual(['https://ea.test/shell/large/1/901/none/guid.png']);
  expect(assets.set('New Family', category, { slug: 'new-family' }, [{ rarityEaId: 902 }, { rarityEaId: 903 }, { rarityEaId: 902 }]))
    .toEqual([902, 903].map(id => `https://ea.test/shell/large/1/${id}/none/guid.png`));
});
