import { bunker } from './bunker';
import type { ZombiesMap } from './compound';
import { killhouse } from './killhouse';
import { outpost } from './outpost';
import type { ArenaMap } from './types';
import { yard } from './yard';

export type StageId = 'killhouse' | 'yard' | 'bunker' | 'outpost';

export const MAPS: Record<StageId, { title: string; blurb: string; kind: 'arena' | 'zombies'; build: () => ArenaMap | ZombiesMap }> = {
  killhouse: {
    title: 'KILLHOUSE', kind: 'arena', build: killhouse,
    blurb: 'Arena. Three lanes and a catwalk at sunset.',
  },
  yard: {
    title: 'CONTAINER YARD', kind: 'arena', build: yard,
    blurb: 'Arena. Tight cross alleys, stacked containers and two overlooks.',
  },
  bunker: {
    title: 'DER BUNKER', kind: 'zombies', build: bunker,
    blurb: 'Zombies. Two roofed rooms and a yard in the rain.',
  },
  outpost: {
    title: 'OUTPOST COURTYARD', kind: 'zombies', build: outpost,
    blurb: 'Zombies. A moonlit ruin: run the loop around the fountain.',
  },
};
