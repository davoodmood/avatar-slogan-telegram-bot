import fs from 'fs';
import path from 'path';
import type { ChatConfig } from './product';
import type { Audience } from './types';
import { defaultPackForAudience, defaultTier } from './product';

type StoreShape = {
  chats: Record<string, ChatConfig>;
};

const STORE_PATH =
  process.env.CHAT_CONFIG_STORE_PATH?.trim() ||
  path.resolve(process.cwd(), 'data', 'chat-config.json');

let cache: StoreShape | null = null;
let writeInFlight: Promise<void> | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

async function loadStore(): Promise<StoreShape> {
  if (cache) return cache;
  try {
    const raw = await fs.promises.readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as StoreShape;
    cache = {
      chats: parsed?.chats && typeof parsed.chats === 'object' ? parsed.chats : {},
    };
    return cache;
  } catch {
    cache = { chats: {} };
    return cache;
  }
}

async function persistStore(shape: StoreShape): Promise<void> {
  await fs.promises.mkdir(path.dirname(STORE_PATH), { recursive: true });
  const tmp = `${STORE_PATH}.tmp`;
  const json = JSON.stringify(shape, null, 2);
  await fs.promises.writeFile(tmp, json, 'utf8');
  await fs.promises.rename(tmp, STORE_PATH);
}

async function queueWrite(): Promise<void> {
  if (!cache) return;
  if (writeInFlight) {
    writeInFlight = writeInFlight.then(() => persistStore(cache!));
    return writeInFlight;
  }
  writeInFlight = persistStore(cache).finally(() => {
    writeInFlight = null;
  });
  return writeInFlight;
}

export async function getChatConfig(chatId: number): Promise<ChatConfig | null> {
  const store = await loadStore();
  return store.chats[String(chatId)] ?? null;
}

export async function ensureChatConfig(chatId: number, audience: Audience): Promise<ChatConfig> {
  const store = await loadStore();
  const key = String(chatId);
  const existing = store.chats[key];
  if (existing) return existing;

  const created: ChatConfig = {
    chatId,
    audience,
    verticalPack: defaultPackForAudience(audience),
    tier: defaultTier(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  store.chats[key] = created;
  await queueWrite();
  return created;
}

export async function setChatConfig(
  chatId: number,
  patch: Partial<Pick<ChatConfig, 'verticalPack' | 'tier' | 'audience'>>,
): Promise<ChatConfig> {
  const store = await loadStore();
  const key = String(chatId);
  const existing = store.chats[key] ?? {
    chatId,
    audience: patch.audience ?? 'unknown',
    verticalPack: patch.verticalPack ?? 'saas-community',
    tier: patch.tier ?? 'starter',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  const updated: ChatConfig = {
    ...existing,
    ...patch,
    updatedAt: nowIso(),
  };
  store.chats[key] = updated;
  await queueWrite();
  return updated;
}

export function getStorePathForDebug(): string {
  return STORE_PATH;
}

