import { createSeasonContext, ownData } from '../../fc27/prelaunch-contract.js';
import { isSpecialPlayerCard } from '../../domain/player-rarity.js';

const identity = value => Number.isSafeInteger(value) && value > 0;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
const boolean = value => typeof value === 'boolean' ? value : null;
const at = (value, keys) => keys.reduce((next, key) => ownData(next, key), value);

// FC27 UTItemEntity keeps a few ownership-independent fields on the loaded
// static DTO. Read only data descriptors from the entity first, then the
// observed _data/_staticData containers; never execute a model getter.
const itemData = (item, key) => {
  const direct = ownData(item, key);
  if (direct !== undefined) return direct;
  for (const container of [ownData(item, '_data'), ownData(item, 'data'), ownData(item, '_staticData')]) {
    const value = ownData(container, key);
    if (value !== undefined) return value;
  }
  return undefined;
};

// FC27's live UTItemEntity does not expose `type` as an own data field. The
// native entity contract exposes the pure `isPlayer()` predicate instead.
// Prefer the explicit DTO field when present, then use that observed method;
// unknown entities remain non-player rather than being guessed as players.
export function isFc27PlayerItem(item) {
  const type = ownData(item, 'type');
  if (type === 'player') return true;
  if (type !== undefined && type !== null) return false;
  try { return typeof item?.isPlayer === 'function' && item.isPlayer() === true; }
  catch { return false; }
}
function numbers(value, limit, min, max) {
  if (!Array.isArray(value) || value.length > limit) return null;
  const result = Array.from({ length: value.length }, (_, index) => integer(ownData(value, String(index)), min, max));
  return result.includes(null) || new Set(result).size !== result.length ? null : Object.freeze(result);
}

// Verified 2026-09-17 against the selected User -> Persona -> SKU -> Club chain.
// Returned identities stay inside the provider; diagnostic reports export booleans only.
export function readFc27Context(root) {
  const service = at(root, ['services', 'User']);
  const userId = ownData(service, 'currentUserId');
  const user = at(service, ['repository', '_collection', String(userId)]);
  const personaId = ownData(user, 'selectedPersona');
  const persona = at(user, ['_personas', '_collection', String(personaId)]);
  const sku = ownData(persona, '_sku');
  const club = at(persona, ['clubs', '_collection', String(sku)]);
  const platform = ownData(club, 'platform');
  if (![27, '27'].includes(ownData(root, 'APP_YEAR_SHORT')) || ownData(root, 'APP_YEAR') !== 2027
      || !identity(userId) || ownData(user, 'id') !== userId
      || !identity(personaId) || ownData(persona, 'id') !== personaId
      || typeof sku !== 'string' || !/^[A-Za-z0-9_-]{1,60}$/.test(sku) || ownData(club, 'sku') !== sku
      || ownData(club, 'year') !== 2027 || typeof platform !== 'string'
      || !/^[A-Za-z0-9_-]{1,24}$/.test(platform) || /^(none|unknown|default)$/i.test(platform)) {
    throw new Error('FC27_CONTEXT_UNAVAILABLE');
  }
  return createSeasonContext({ season: '27', accountScope: `ea:${userId}:${personaId}`, platform: `${platform}:${sku}` });
}

function entries(value) {
  for (let i = 0; i < 3 && ownData(value, '_collection') !== undefined; i++) value = ownData(value, '_collection');
  if (!value || typeof value !== 'object' || !Array.isArray(value)
      && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('FC27_COLLECTION_UNAVAILABLE');
  const keys = Object.getOwnPropertyNames(value).filter(key => key !== 'length');
  if (keys.length > 20000) throw new Error('FC27_COLLECTION_LIMIT');
  return keys.map(key => {
    const item = ownData(value, key);
    if (!item || typeof item !== 'object') throw new Error('FC27_COLLECTION_UNAVAILABLE');
    return item;
  });
}

// EA Web App 11502's enum has presentation-only entries and no RARE member.
// Its player entity still stores the explicit card payload's rareflag; FSU
// admits exactly 0/1 as normal and the FC27 market reader uses the same bound.
// Recognize this observed enum, not an arbitrary missing or changed enum.
const itemRarity11502 = Object.entries({ NONE: 0, LOCK: 2, MANNEQUIN: 201, MULTI_MANNEQUIN: 202, DEFAULT: 999,
  0: 'NONE', 2: 'LOCK', 201: 'MANNEQUIN', 202: 'MULTI_MANNEQUIN', 999: 'DEFAULT' });
function verifiedPlayerRarityEncoding(root) {
  const rarity = ownData(root, 'ItemRarity');
  if (ownData(rarity, 'NONE') !== 0) return false;
  if (ownData(rarity, 'RARE') === 1) return true;
  return typeof rarity === 'object' && !('RARE' in rarity)
    && Object.getOwnPropertyNames(rarity).length === itemRarity11502.length
    && itemRarity11502.every(([key, value]) => ownData(rarity, key) === value);
}

export function snapshotFc27ClubPlayer(item, root) {
  const get = key => ownData(item, key);
  const id = get('id');
  const definitionId = get('definitionId');
  if (!identity(id) || !identity(definitionId)) throw new Error('FC27_CACHED_ITEM_IDENTITY_CONFLICT');
  const upgrades = get('upgrades');
  const noUpgrades = upgrades === null;
  const pile = get('utasPile');
  const clubPile = at(root, ['ItemPile', 'CLUB']);
  const evolutionPile = at(root, ['ItemPile', 'EVOLUTION']);
  const baseRarity = integer(get('_rareflag'), 0, 10000);
  const cosmetics = get('cosmetics');
  const hyper = get('_hyperCosmeticDTOs');
  const cosmetic = Array.isArray(cosmetics) && hyper && typeof hyper === 'object'
    && !Array.isArray(hyper) ? cosmetics.length > 0 || Object.getOwnPropertyNames(hyper).length > 0 : null;
  const limitedType = integer(get('limitedUseType'), 0, 100);
  const none = at(root, ['LimitedUseType', 'NONE']);
  const startTime = integer(get('startTime'), -1, Number.MAX_SAFE_INTEGER);
  const endTime = integer(get('endTime'), -1, Number.MAX_SAFE_INTEGER);
  const auctionState = ownData(get('_auction'), '_tradeState');
  const inactive = at(root, ['AuctionTradeStateEnum', 'INACTIVE']);
  const active = at(root, ['AuctionTradeStateEnum', 'ACTIVE']);
  // FC27 uses both spellings and, depending on which repository hydrated the
  // entity, may put the value in the static DTO.  Read every explicit signal
  // before applying the Only Untradeable fail-closed policy.  In particular,
  // a live `untradeable: true` card must not become `unknown` merely because
  // `tradable` is absent; that was the source of large Club candidate losses
  // in Puzzle diagnostics.
  const observedTradable = boolean(itemData(item, 'tradeable'))
    ?? boolean(itemData(item, 'tradable'));
  const observedUntradeable = boolean(itemData(item, 'untradeable'));
  const observedUntradeableCount = integer(itemData(item, 'untradeableCount'), 0, 10000);
  // EA keeps the ownership flag on the entity method in some repositories,
  // while the DTO fields are omitted. Read that explicit method when present;
  // when EA supplies only `untradeableCount`, follow FSU's zero/nonzero rule.
  let methodTradeable = null;
  try {
    if (typeof item?.isTradeable === 'function') {
      const value = item.isTradeable();
      methodTradeable = typeof value === 'boolean' ? value : null;
    } else if (typeof item?.isUntradeable === 'function') {
      const value = item.isUntradeable();
      methodTradeable = typeof value === 'boolean' ? !value : null;
    }
  } catch { methodTradeable = null; }
  const tradeable = observedTradable !== null ? observedTradable
    : observedUntradeable !== null ? !observedUntradeable
      : methodTradeable !== null ? methodTradeable
        // FSU's Only Untradeable filter treats a positive count as untradeable
        // and a present zero count as tradeable. Keep absent counts unknown;
        // do not turn missing EA metadata into an eligible material.
        : observedUntradeableCount !== null ? observedUntradeableCount > 0 ? false : true : null;
  const snapshot = { id, definitionId, type: 'player',
    pile: clubPile !== undefined && pile === clubPile ? 'club' : null,
    rating: noUpgrades ? integer(get('_rating'), 1, 99) : null,
    rarity: noUpgrades ? baseRarity : null,
    special: noUpgrades && baseRarity !== null && verifiedPlayerRarityEncoding(root)
      ? isSpecialPlayerCard({ rareflag: baseRarity }) : null,
    evolution: evolutionPile !== undefined && pile === evolutionPile ? true : noUpgrades ? false : upgrades === undefined ? null : true,
    cosmetic, concept: boolean(get('concept')),
    academyEnrolled: noUpgrades ? false : boolean(ownData(upgrades, 'enrolled')),
    // In the live FC27 payload `tradable` is absent on the entity and is
    // exposed by its loaded static DTO. Preserve null when all observed data
    // layers omit it so Only Untradeable remains fail-closed.
    tradeable, untradeableCount: observedUntradeableCount, loans: integer(get('loans'), -1, 10000),
    limitedUse: limitedType !== null && Number.isInteger(none) && startTime !== null && endTime !== null
      ? limitedType !== none || startTime !== -1 || endTime !== -1 : null,
    leagueId: integer(get('leagueId'), 1, 1e9),
    // Observed FC27 data properties. No getters or upgrade-position fallback.
    nationId: integer(get('nationId'), 1, 1e9), teamId: integer(get('teamId'), 1, 1e9),
    positions: noUpgrades ? numbers(get('basePossiblePositions'), 28, 0, 27) : null,
    groups: noUpgrades ? numbers(get('groups'), 128, 0, 1e9) : null,
    state: typeof get('state') === 'string' && get('state').length <= 32 ? get('state') : null,
    activeTrade: auctionState === active && active === 'active' ? true
      : auctionState === inactive && inactive === 'inactive' && get('state') === 'free' ? false : null,
    // These need explicit FSU/active-squad policy evidence, not cached defaults.
    locked: null, activeSquad: null, protected: null };
  // Display-only quote: not a safety fingerprint or an executable sale price.
  const marketAverage = integer(get('_marketAverage'), 1, 15000000);
  return Object.freeze({ ...snapshot, safetyFingerprint: JSON.stringify(snapshot), marketAverage });
}

function cachedClubPlayers(root) {
  const playerType = at(root, ['ItemType', 'PLAYER']);
  if (playerType !== 'player') throw new Error('FC27_PLAYER_TYPE_UNVERIFIED');
  const cached = entries(at(root, ['repositories', 'Item', 'club', 'items']));
  return { cachedEntries: cached.length, players: cached.filter(isFc27PlayerItem) };
}

// Count exactly the same Club players as the planner, before Storage, reservations
// or material filters, without normalizing every player twice.
export const countFc27CachedClubPlayers = root => cachedClubPlayers(root).players.length;

export function readFc27CachedClub(root) {
  const context = readFc27Context(root);
  const { cachedEntries, players } = cachedClubPlayers(root);
  const items = players.map(item => snapshotFc27ClubPlayer(item, root));
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('FC27_CACHED_ITEM_IDENTITY_CONFLICT');
  if (JSON.stringify(readFc27Context(root)) !== JSON.stringify(context)) throw new Error('FC27_CONTEXT_CHANGED');
  return Object.freeze({ schema: 1, context, kind: 'cached-club-inspection', status: 'partial',
    complete: false, liveExecutionEnabled: false, cachedEntries, items: Object.freeze(items) });
}

// Read a cached EA item pile without refreshing it.  Puzzle planning uses the
// same Club cache plus the already hydrated SBC Storage cache; callers must
// still revalidate exact identities before any write.  This helper intentionally
// never invokes a request or repository mutation.
export function readFc27CachedPile(root, pile = 'club') {
  if (!['club', 'storage'].includes(pile)) throw new Error('FC27_CACHED_PILE_UNSUPPORTED');
  const context = readFc27Context(root);
  const repository = at(root, ['repositories', 'Item']);
  let raw;
  if (pile === 'club') raw = at(repository, ['club', 'items']);
  else {
    try {
      const getter = ownData(repository, 'getStorageItems');
      if (typeof getter === 'function') raw = getter.call(repository);
    } catch { raw = undefined; }
    raw ??= ownData(repository, 'storage');
  }
  const collection = raw?._collection ?? raw;
  if (!collection || typeof collection !== 'object') {
    return Object.freeze({ schema: 1, context, pile, status: 'unavailable', complete: false, items: Object.freeze([]) });
  }
  const keys = Array.isArray(collection) ? Array.from({ length: collection.length }, (_, i) => String(i))
    : Object.getOwnPropertyNames(collection).filter(key => key !== 'length');
  if (keys.length > 20000) throw new Error('FC27_CACHED_PILE_LIMIT');
  const items = [];
  for (const key of keys) {
    const entity = ownData(collection, key);
    if (!entity || !isFc27PlayerItem(entity)) continue;
    const snapshot = snapshotFc27ClubPlayer(entity, root);
    items.push(Object.freeze({ ...snapshot, pile }));
  }
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('FC27_CACHED_ITEM_IDENTITY_CONFLICT');
  if (JSON.stringify(readFc27Context(root)) !== JSON.stringify(context)) throw new Error('FC27_CONTEXT_CHANGED');
  return Object.freeze({ schema: 1, context, pile, status: 'partial', complete: false,
    cachedEntries: keys.length, items: Object.freeze(items) });
}
