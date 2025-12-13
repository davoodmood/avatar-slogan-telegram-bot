import type { Audience } from './types';

export type VerticalPack =
  | 'franchise'
  | 'fintech'
  | 'healthcare'
  | 'saas-community'
  | 'education';

export type Tier = 'starter' | 'pro' | 'enterprise';

export type ChatConfig = {
  chatId: number;
  audience: Audience;
  verticalPack: VerticalPack;
  tier: Tier;
  createdAt: string;
  updatedAt: string;
};

export const VERTICAL_PACKS: ReadonlyArray<VerticalPack> = [
  'franchise',
  'fintech',
  'healthcare',
  'saas-community',
  'education',
];

export const TIERS: ReadonlyArray<Tier> = ['starter', 'pro', 'enterprise'];

function getEnv(name: string): string | undefined {
  const v = process.env[name];
  if (!v) return undefined;
  const trimmed = v.trim();
  return trimmed.length ? trimmed : undefined;
}

export function defaultTier(): Tier {
  const v = (getEnv('DEFAULT_TIER') ?? 'starter').toLowerCase();
  if (v === 'starter' || v === 'pro' || v === 'enterprise') return v;
  return 'starter';
}

export function defaultPackForAudience(audience: Audience): VerticalPack {
  const byAudience =
    audience === 'broadcast'
      ? getEnv('DEFAULT_VERTICAL_PACK_BROADCAST')
      : getEnv('DEFAULT_VERTICAL_PACK_COMMUNITY');
  const v = (byAudience ?? 'saas-community').toLowerCase();
  if (VERTICAL_PACKS.includes(v as VerticalPack)) return v as VerticalPack;
  return 'saas-community';
}

export function parseVerticalPack(input: string | undefined): VerticalPack | null {
  if (!input) return null;
  const v = input.trim().toLowerCase();
  if (VERTICAL_PACKS.includes(v as VerticalPack)) return v as VerticalPack;
  return null;
}

export function parseTier(input: string | undefined): Tier | null {
  if (!input) return null;
  const v = input.trim().toLowerCase();
  if (v === 'starter' || v === 'pro' || v === 'enterprise') return v;
  return null;
}

export function chatConfigSummary(c: ChatConfig): string {
  return `Pack: ${c.verticalPack}\nTier: ${c.tier}\nAudience: ${c.audience}\nChat ID: ${c.chatId}`;
}

