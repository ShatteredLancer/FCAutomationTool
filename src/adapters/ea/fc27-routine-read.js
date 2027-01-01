import { ownData } from '../../fc27/prelaunch-contract.js';
import { createFc27SbcReader } from './fc27-sbc-contract.js';
import { projectFc27CatalogChallenge } from './fc27-challenge-catalog.js';

const number = (row, key) => {
  const n = ownData(row, key);
  return Number.isSafeInteger(n) && n >= 0 && n <= 9999999999 ? n : null;
};
const text = (row, key) => {
  const value = ownData(row, key);
  return typeof value === 'string' && value.trim() && value.length <= 160 && !/[\u0000-\u001f]/.test(value) ? value.trim() : null;
};
function values(source, max) {
  const data = ownData(source, '_collection') ?? source;
  if (!data || typeof data !== 'object') return [];
  const keys = Object.keys(data);
  if (keys.length > max) throw Error('ROUTINE_CATALOG_INVALID');
  return keys.map(key => ownData(data, key));
}

// getSets returns UTSBCSetEntity, not the wire payload. The factory has
// already converted the end time and selected the interval counter.
export function projectRoutineSet(set) {
  const id = number(set, 'id'), name = text(set, 'name');
  // EA's hidden flag skips the set detail page, not the challenge. The
  // native hub opens challenges[0] directly for these single-task sets.
  if (!id || id >= 1e9 || !name) return null;
  const fields = ['repeats', 'challengesCount', 'challengesCompletedCount', 'refreshInterval',
    'scoreRequirement', 'totalSubmittedScore', 'timesCompleted', 'startTime', 'endTime'];
  const rewards = ownData(set, 'awards');
  return { id, name, repeatabilityMode: text(set, 'repeatabilityMode'),
    ...Object.fromEntries(fields.map(key => [key, number(set, key)])),
    rewards: rewards == null ? null : values(rewards, 12).map(item => ({
      type: text(item,'type'), value: number(item,'value'), count: number(item,'count'),
      tradable: typeof ownData(item,'tradable') === 'boolean' ? ownData(item,'tradable') : null
    })) };
}

export function projectRoutineChild(item, setId) {
  const child = projectFc27CatalogChallenge(item, setId);
  const score = number(item, 'scoreRequirement'), submitted = number(item, 'submittedScore');
  return { ...child, score, submitted, remainingScore: score > 0 && submitted !== null ? Math.max(0, score - submitted) : null };
}

export function projectRoutinePacks(response) {
  const packs = ownData(response, 'purchase');
  if (!Array.isArray(packs) || packs.length > 10000) throw Error('ROUTINE_PACKS_UNVERIFIED');
  const result = new Map();
  for (const pack of packs) {
    const group = ownData(ownData(pack, 'displayGroup'), 'value');
    if (typeof group !== 'string') throw Error('ROUTINE_PACKS_UNVERIFIED');
    if (group !== 'mypacks' || ownData(pack, 'packType') !== 'CARDPACK') continue;
    const id = number(pack, 'id'), quantity = number(pack, 'quantity');
    if (!id || quantity === null) throw Error('ROUTINE_PACKS_UNVERIFIED');
    if (!quantity) continue;
    const untradeable = ownData(pack, 'untradeable');
    if (typeof untradeable !== 'boolean') throw Error('ROUTINE_PACKS_UNVERIFIED');
    const prior = result.get(id);
    const name = text(pack, 'name') ?? 'Pack ' + id;
    if (prior && (prior.name !== name || prior.untradeable !== untradeable)) throw Error('ROUTINE_PACKS_UNVERIFIED');
    result.set(id, { id, name, untradeable, quantity: (prior?.quantity ?? 0) + quantity });
    if (result.get(id).quantity > 10000) throw Error('ROUTINE_PACKS_UNVERIFIED');
  }
  return [...result.values()];
}

function checked(source) {
  const sets = source.map(projectRoutineSet).filter(Boolean);
  if (new Set(sets.map(s => s.id)).size !== sets.length) throw Error('ROUTINE_CATALOG_INVALID');
  return sets;
}

export async function openRoutineCatalog(root, current) {
  const reader = await createFc27SbcReader(root, { current, daily:true });
  const sets = checked(await reader.sets());
  if (!sets.length) throw Error('ROUTINE_CATALOG_EMPTY');
  // The hub can retain more sets than the detached DAO returns (notably
  // Streamlined sets). Show these as hints only, never as current progress.
  const repo = ownData(ownData(ownData(root,'services'),'SBC'),'repository');
  const cached = values(ownData(repo,'sets'),500).flatMap(item => {
    const id = number(item,'id'), name = text(item,'name');
    return id && name && !sets.some(s=>s.id===id) ? [{id,name,cachedOnly:true}] : [];
  });
  sets.push(...cached);
  return { sets, children: async setId => {
    const set = sets.find(row => row.id === setId);
    if (!set || set.cachedOnly) throw Error('ROUTINE_SET_CHANGED');
    const children = (await reader.challenges(setId)).map(item => projectRoutineChild(item, setId));
    if (children.length !== set.challengesCount || new Set(children.map(child => child.id)).size !== children.length)
      throw Error('ROUTINE_INCOMPLETE');
    return children;
  }, setFor: id => sets.find(s => s.id === id) ?? null };
}
