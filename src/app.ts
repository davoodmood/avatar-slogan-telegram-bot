import TelegramBot from 'node-telegram-bot-api'
import axios from 'axios';
import Jimp from 'jimp';
import { emitN8nEvent } from './n8n';
import type { Audience } from './types';
import type { ChatConfig } from './product';
import { VERTICAL_PACKS, TIERS, chatConfigSummary, parseTier, parseVerticalPack } from './product';
import { ensureChatConfig, getChatConfig, getStorePathForDebug, setChatConfig } from './store';
import { answerSupportQuestion } from './support';
const fs = require('fs');
require('dotenv').config();
// Set the value below in the .env file with the Telegram token you receive from @BotFather
const token: string = `${process.env.BOT_TOKEN}`;
const bot: TelegramBot = new TelegramBot(token, {polling: true});

function getEnv(name: string): string | undefined {
    const v = process.env[name];
    if (!v) return undefined;
    const trimmed = v.trim();
    return trimmed.length ? trimmed : undefined;
}

function audienceFromChatType(chatType: string | undefined): Audience {
    if (chatType === 'channel') return 'broadcast';
    if (chatType === 'group' || chatType === 'supergroup') return 'community';
    return 'unknown';
}

function enabledForAudience(audience: Audience): boolean {
    const raw = (getEnv('N8N_AUDIENCES') ?? 'community,broadcast').toLowerCase();
    const allow = new Set(raw.split(',').map(s => s.trim()).filter(Boolean));
    return allow.has(audience);
}

function isAdminStatus(status: string | undefined): boolean {
    return status === 'administrator' || status === 'creator';
}

let botUserId: number | null = null;
bot.getMe()
    .then(me => { botUserId = me.id; })
    .catch(err => console.error('[telegram] getMe failed', err));

async function emitAdminPackageEvent(
    event: string,
    base: Record<string, unknown>,
    chatConfig?: ChatConfig | null,
): Promise<void> {
    const chatType = base.chatType as string | undefined;
    const audience = audienceFromChatType(chatType);
    if (!enabledForAudience(audience)) return;
    await emitN8nEvent(event, {
        ...base,
        audience,
        package: 'admin+content-ops',
        version: '1.0.0',
        product: chatConfig
            ? {
                verticalPack: chatConfig.verticalPack,
                tier: chatConfig.tier,
                audience: chatConfig.audience,
              }
            : undefined,
    });
}

async function enrichChatContext(chatId: number): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};

    try {
        const chat = await bot.getChat(String(chatId) as any);
        out.chat = {
            id: chat.id,
            type: (chat as any).type,
            title: (chat as any).title,
            username: (chat as any).username,
            description: (chat as any).description,
            invite_link: (chat as any).invite_link,
            linked_chat_id: (chat as any).linked_chat_id,
        };
        out.chatType = (chat as any).type;
    } catch (err) {
        out.chat = { id: chatId };
    }

    if (botUserId != null) {
        try {
            const botMember = await bot.getChatMember(String(chatId) as any, String(botUserId) as any);
            out.botMember = {
                status: botMember.status,
                can_be_edited: (botMember as any).can_be_edited,
                can_manage_chat: (botMember as any).can_manage_chat,
                can_post_messages: (botMember as any).can_post_messages,
                can_edit_messages: (botMember as any).can_edit_messages,
                can_delete_messages: (botMember as any).can_delete_messages,
                can_manage_video_chats: (botMember as any).can_manage_video_chats,
                can_restrict_members: (botMember as any).can_restrict_members,
                can_promote_members: (botMember as any).can_promote_members,
                can_change_info: (botMember as any).can_change_info,
                can_invite_users: (botMember as any).can_invite_users,
                can_pin_messages: (botMember as any).can_pin_messages,
                can_manage_topics: (botMember as any).can_manage_topics,
                is_anonymous: (botMember as any).is_anonymous,
            };
        } catch (err) {
            // no-op; some chats may restrict access or bot not fully added yet
        }
    }

    try {
        const admins = await bot.getChatAdministrators(String(chatId) as any);
        out.admins = admins.map(a => ({
            user: {
                id: a.user.id,
                username: a.user.username,
                first_name: a.user.first_name,
                last_name: a.user.last_name,
                is_bot: a.user.is_bot,
            },
            status: a.status,
            custom_title: (a as any).custom_title,
            can_manage_chat: (a as any).can_manage_chat,
            can_post_messages: (a as any).can_post_messages,
            can_edit_messages: (a as any).can_edit_messages,
            can_delete_messages: (a as any).can_delete_messages,
            can_manage_video_chats: (a as any).can_manage_video_chats,
            can_restrict_members: (a as any).can_restrict_members,
            can_promote_members: (a as any).can_promote_members,
            can_change_info: (a as any).can_change_info,
            can_invite_users: (a as any).can_invite_users,
            can_pin_messages: (a as any).can_pin_messages,
            can_manage_topics: (a as any).can_manage_topics,
        }));
    } catch (err) {
        // no-op
    }

    return out;
}

async function userIsAdminInChat(userId: number, chatId: number): Promise<boolean> {
    try {
        const member = await bot.getChatMember(String(chatId) as any, String(userId) as any);
        return isAdminStatus(member.status);
    } catch {
        return false;
    }
}

function isPrivateChat(msg: TelegramBot.Message): boolean {
    return (msg.chat as any)?.type === 'private';
}

function parseChatId(input: string | undefined): number | null {
    if (!input) return null;
    const trimmed = input.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return Math.trunc(n);
}

// --- Admin + Content Ops package (groups/supergroups + channels) ---
(bot as any).on('my_chat_member', async (update: any) => {
    const chat = update?.chat;
    const chatId: number | undefined = chat?.id;
    if (typeof chatId !== 'number') return;

    const oldStatus: string | undefined = update?.old_chat_member?.status;
    const newStatus: string | undefined = update?.new_chat_member?.status;

    const actor = update?.from;
    const base: Record<string, unknown> = {
        chatId,
        chatType: chat?.type,
        chatTitle: chat?.title,
        actor: actor ? { id: actor.id, username: actor.username, first_name: actor.first_name, last_name: actor.last_name } : undefined,
        oldStatus,
        newStatus,
        rawUpdateType: 'my_chat_member',
    };

    const ctx = await enrichChatContext(chatId);
    const audience = audienceFromChatType(chat?.type);
    const chatConfig = await ensureChatConfig(chatId, audience);

    const wasInChat = oldStatus && oldStatus !== 'left' && oldStatus !== 'kicked';
    const isInChat = newStatus && newStatus !== 'left' && newStatus !== 'kicked';

    if (!wasInChat && isInChat) {
        await emitAdminPackageEvent('admin.on_bot_added_to_chat', { ...base, ...ctx }, chatConfig);

        // Content ops bootstrap (provisioning, calendars, templates, etc. via n8n)
        await emitAdminPackageEvent('content.ops.workspace_provision_requested', { ...base, ...ctx }, chatConfig);
        return;
    }

    if (!isAdminStatus(oldStatus) && isAdminStatus(newStatus)) {
        await emitAdminPackageEvent('admin.on_bot_promoted_to_admin', { ...base, ...ctx }, chatConfig);

        // Rights check is critical for broadcast channels; also valuable for community moderation.
        await emitAdminPackageEvent('content.ops.post_rights_verified', { ...base, ...ctx }, chatConfig);
        return;
    }

    if (isAdminStatus(oldStatus) && !isAdminStatus(newStatus) && isInChat) {
        await emitAdminPackageEvent('admin.on_admin_removed_or_permissions_changed', { ...base, ...ctx }, chatConfig);
    }
});

(bot as any).on('chat_member', async (update: any) => {
    const chat = update?.chat;
    const chatId: number | undefined = chat?.id;
    if (typeof chatId !== 'number') return;

    const oldStatus: string | undefined = update?.old_chat_member?.status;
    const newStatus: string | undefined = update?.new_chat_member?.status;
    const actor = update?.from;
    const targetUser = update?.new_chat_member?.user;

    // admin events are most valuable for governance; ignore noisy non-admin membership transitions
    const adminChanged =
        (isAdminStatus(oldStatus) !== isAdminStatus(newStatus)) ||
        (isAdminStatus(newStatus) && isAdminStatus(oldStatus) && JSON.stringify(update?.old_chat_member) !== JSON.stringify(update?.new_chat_member));

    if (!adminChanged) return;

    const base: Record<string, unknown> = {
        chatId,
        chatType: chat?.type,
        chatTitle: chat?.title,
        actor: actor ? { id: actor.id, username: actor.username, first_name: actor.first_name, last_name: actor.last_name } : undefined,
        target: targetUser ? { id: targetUser.id, username: targetUser.username, first_name: targetUser.first_name, last_name: targetUser.last_name, is_bot: targetUser.is_bot } : undefined,
        oldStatus,
        newStatus,
        rawUpdateType: 'chat_member',
    };

    const ctx = await enrichChatContext(chatId);
    const audience = audienceFromChatType(chat?.type);
    const chatConfig = await ensureChatConfig(chatId, audience);

    if (!isAdminStatus(oldStatus) && isAdminStatus(newStatus)) {
        await emitAdminPackageEvent('admin.on_new_admin_addition', { ...base, ...ctx }, chatConfig);
        return;
    }

    await emitAdminPackageEvent('admin.on_admin_removed_or_permissions_changed', { ...base, ...ctx }, chatConfig);
});

function maybeEmitServiceMessageEvents(msg: TelegramBot.Message, updateSource: 'message' | 'channel_post'): void {
    const chatId = msg.chat?.id;
    if (typeof chatId !== 'number') return;

    const base: Record<string, unknown> = {
        chatId,
        chatType: (msg.chat as any)?.type,
        chatTitle: (msg.chat as any)?.title,
        rawUpdateType: updateSource,
        messageId: msg.message_id,
        date: msg.date,
    };

    // Pinned message change is the most useful “content ops” signal.
    if ((msg as any).pinned_message) {
        void (async () => {
            const ctx = await enrichChatContext(chatId);
            const audience = audienceFromChatType((msg.chat as any)?.type);
            const chatConfig = await ensureChatConfig(chatId, audience);
            await emitAdminPackageEvent('admin.on_pinned_message_changed', {
                ...base,
                ...ctx,
                pinned: {
                    message_id: (msg as any).pinned_message?.message_id,
                    text: (msg as any).pinned_message?.text,
                },
            }, chatConfig);
        })();
    }

    // Chat settings drift signals (title/photo, etc.)
    const hasSettingsChange =
        Boolean((msg as any).new_chat_title) ||
        Boolean((msg as any).new_chat_photo) ||
        Boolean((msg as any).delete_chat_photo) ||
        Boolean((msg as any).migrate_to_chat_id) ||
        Boolean((msg as any).migrate_from_chat_id);

    if (hasSettingsChange) {
        void (async () => {
            const ctx = await enrichChatContext(chatId);
            const audience = audienceFromChatType((msg.chat as any)?.type);
            const chatConfig = await ensureChatConfig(chatId, audience);

            if ((msg as any).migrate_to_chat_id || (msg as any).migrate_from_chat_id) {
                await emitAdminPackageEvent('admin.on_chat_migration_to_supergroup', {
                    ...base,
                    ...ctx,
                    migrate_to_chat_id: (msg as any).migrate_to_chat_id,
                    migrate_from_chat_id: (msg as any).migrate_from_chat_id,
                }, chatConfig);
                return;
            }

            await emitAdminPackageEvent('admin.on_chat_settings_changed', {
                ...base,
                ...ctx,
                new_chat_title: (msg as any).new_chat_title,
                new_chat_photo: Boolean((msg as any).new_chat_photo),
                delete_chat_photo: Boolean((msg as any).delete_chat_photo),
            }, chatConfig);
        })();
    }
}

bot.on('message', (msg) => {
    // Existing avatar-slogan behavior
    let btnA = `${process.env.BUTTON_CALL_TO_ACTION}`;
    if (msg.text?.includes(btnA)) {
        processImage(msg);
    }

    // Admin/content-ops service messages (groups/supergroups)
    maybeEmitServiceMessageEvents(msg, 'message');
});

bot.on('channel_post', (msg: any) => {
    // Admin/content-ops service messages (channels)
    maybeEmitServiceMessageEvents(msg as TelegramBot.Message, 'channel_post');
});

// --- Productization commands ---
bot.onText(/^\/pack(?:@\w+)?(?:\s+([\s\S]+))?$/i, async (msg, match) => {
    const rawArgs = (match?.[1] ?? '').trim();
    const args = rawArgs ? rawArgs.split(/\s+/) : [];
    const fromId = msg.from?.id;

    const usage =
        'Pack management:\n' +
        `- /pack status\n` +
        `- /pack set <pack> <tier>   (in groups/supergroups)\n` +
        `- /pack set <chatId> <pack> <tier>   (in private chat; useful for channels)\n` +
        `\nPacks: ${VERTICAL_PACKS.join(' | ')}\n` +
        `Tiers: ${TIERS.join(' | ')}`;

    if (!args.length || args[0].toLowerCase() === 'help') {
        await bot.sendMessage(msg.chat.id, usage);
        return;
    }

    const cmd = args[0].toLowerCase();
    if (cmd === 'status') {
        if (isPrivateChat(msg)) {
            const chatId = parseChatId(args[1]);
            if (!chatId) {
                await bot.sendMessage(msg.chat.id, `In private chat, specify a chatId.\n\n${usage}`);
                return;
            }
            const cfg = await getChatConfig(chatId);
            await bot.sendMessage(msg.chat.id, cfg ? chatConfigSummary(cfg) : `No config found for chatId=${chatId}.`);
            return;
        }

        const chatId = msg.chat.id;
        const audience = audienceFromChatType((msg.chat as any)?.type);
        const cfg = await ensureChatConfig(chatId, audience);
        await bot.sendMessage(msg.chat.id, chatConfigSummary(cfg));
        return;
    }

    if (cmd === 'set') {
        if (!fromId) {
            await bot.sendMessage(msg.chat.id, 'Cannot identify the sender.');
            return;
        }

        if (isPrivateChat(msg)) {
            const targetChatId = parseChatId(args[1]);
            const pack = parseVerticalPack(args[2]);
            const tier = parseTier(args[3]);
            if (!targetChatId || !pack || !tier) {
                await bot.sendMessage(msg.chat.id, `Invalid arguments.\n\n${usage}`);
                return;
            }
            const ok = await userIsAdminInChat(fromId, targetChatId);
            if (!ok) {
                await bot.sendMessage(msg.chat.id, 'You must be an admin of that chat to change its pack/tier.');
                return;
            }

            const chatInfo = await enrichChatContext(targetChatId);
            const audience = audienceFromChatType(chatInfo.chatType as any);
            const updated = await setChatConfig(targetChatId, { verticalPack: pack, tier, audience });
            await bot.sendMessage(msg.chat.id, `Updated:\n${chatConfigSummary(updated)}`);

            await emitAdminPackageEvent(
                'product.pack_changed',
                {
                    chatId: targetChatId,
                    chatType: chatInfo.chatType,
                    actor: { id: fromId, username: msg.from?.username, first_name: msg.from?.first_name, last_name: msg.from?.last_name },
                    change: { verticalPack: pack, tier },
                },
                updated,
            );
            return;
        }

        const targetChatId = msg.chat.id;
        const pack = parseVerticalPack(args[1]);
        const tier = parseTier(args[2]);
        if (!pack || !tier) {
            await bot.sendMessage(msg.chat.id, `Invalid arguments.\n\n${usage}`);
            return;
        }

        const ok = await userIsAdminInChat(fromId, targetChatId);
        if (!ok) {
            await bot.sendMessage(msg.chat.id, 'Only chat admins can change the pack/tier.');
            return;
        }

        const audience = audienceFromChatType((msg.chat as any)?.type);
        const updated = await setChatConfig(targetChatId, { verticalPack: pack, tier, audience });
        await bot.sendMessage(msg.chat.id, `Updated:\n${chatConfigSummary(updated)}`);

        await emitAdminPackageEvent(
            'product.pack_changed',
            {
                chatId: targetChatId,
                chatType: (msg.chat as any)?.type,
                chatTitle: (msg.chat as any)?.title,
                actor: { id: fromId, username: msg.from?.username, first_name: msg.from?.first_name, last_name: msg.from?.last_name },
                change: { verticalPack: pack, tier },
            },
            updated,
        );
        return;
    }

    await bot.sendMessage(msg.chat.id, `Unknown subcommand.\n\n${usage}`);
});

bot.onText(/^\/support(?:@\w+)?(?:\s+([\s\S]+))?$/i, async (msg, match) => {
    const raw = (match?.[1] ?? '').trim();
    const fromId = msg.from?.id;

    let targetChatId: number | null = null;
    let question = raw;

    // In private chat, allow: /support <chatId> <question...>
    if (isPrivateChat(msg) && raw) {
        const parts = raw.split(/\s+/);
        const maybeId = parseChatId(parts[0]);
        if (maybeId) {
            targetChatId = maybeId;
            question = parts.slice(1).join(' ').trim();
        }
    }

    const chatIdForContext = targetChatId ?? msg.chat.id;
    const cfg = targetChatId ? await getChatConfig(targetChatId) : (await getChatConfig(msg.chat.id));

    const { answer, matchedTopic } = answerSupportQuestion(question, { chat: cfg });
    await bot.sendMessage(msg.chat.id, answer);

    // Always forward to n8n when configured (for human/LLM support + ticketing).
    if (fromId) {
        const chatInfo = typeof chatIdForContext === 'number' ? await enrichChatContext(chatIdForContext) : {};
        await emitN8nEvent('support.question', {
            chatId: chatIdForContext,
            chatType: chatInfo.chatType,
            actor: { id: fromId, username: msg.from?.username, first_name: msg.from?.first_name, last_name: msg.from?.last_name },
            question,
            matchedTopic,
            storePathHint: getStorePathForDebug(),
            product: cfg ? { verticalPack: cfg.verticalPack, tier: cfg.tier, audience: cfg.audience } : undefined,
        });
    }
});
async function processImage(msg: TelegramBot.Message): Promise<void> {
    let bannerPosition: string;
    switch (msg.text) {
        case process.env.BANNER_CENTER:
            bannerPosition = 'center-bottom'
            break;
        case process.env.BANNER_RIGHT:
            bannerPosition = 'right-bottom'
            break;
        case process.env.BANNER_LEFT:
            bannerPosition = 'left-bottom'
            break;
        case process.env.CIRCLE_WHITE:
            bannerPosition = 'circle-white'
            break;
        case process.env.CIRCLE_RED:
            bannerPosition = 'circle-red'
            break;
        case process.env.CIRCLE_YELLOW:
            bannerPosition = 'circle-yellow'
            break;
        default:
            bannerPosition = 'center-bottom'
            break;
    }
    bot.getUserProfilePhotos(msg.from?.id!).then(res => {
        bot.sendMessage(msg.chat.id,`${process.env.LOADING_TEXT}`);
        res.photos.forEach((sizes: any): void => {
            for(let index = 0; index < sizes.length; index++) {
                if(index !== 2) continue
                const fileName= `${sizes[index].file_unique_id}-${parseInt((new Date().getTime() / 1000).toFixed(0))}`
                axios.get(`https://api.telegram.org/bot${token}/getFile?file_id=${sizes[index].file_id}`)
                .then(res => { 
                    axios({
                        method: 'get',
                        url: `https://api.telegram.org/file/bot${token}/${res.data.result.file_path}`,
                        responseType: 'arraybuffer'
                    })
                    .then(function (response) {
                        fs.writeFile(`${__dirname}/tmp/${fileName}.jpg`, response.data,(error: Error)=>{
                            Jimp.read(`${__dirname}/tmp/${fileName}.jpg`, (err, fir_img) => {
                                if(err) {
                                    console.log(err);
                                } else {
                                    Jimp.read(`${__dirname}/../assets/overlays/${bannerPosition}.png`, (err, sec_img) => {
                                        if(err) {
                                            console.log(err);
                                        } else {
                                            fir_img.composite(sec_img, 0, 0);
                                            fir_img.write(`${__dirname}/tmp/${fileName}.jpg`);
                                            fir_img.write(`${__dirname}/tmp/${fileName}.jpg`, () =>{
                                                bot.sendPhoto(
                                                    msg.chat.id,
                                                    `${__dirname}/tmp/${fileName}.jpg`,
                                                    {caption : `${process.env.RETURNED_MESSAGE}`} 
                                                )
                                                .then(() => {
                                                    // Delete the file in tmp folder
                                                    fs.unlink(`${__dirname}/tmp/${fileName}.jpg`, (err: Error) => {
                                                        if (err) {
                                                            console.error(err)
                                                            return
                                                        }
                                                        //edited file removed
                                                        })
                                                })
                                            });
                                        }
                                    })
                                }
                            });
                        })
                    });
                })
            }
        })
    })
}

bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, `${process.env.WELCOME_MSG}`, {
        "reply_markup": {
            "keyboard": [
            [                
                {
                    text: `${process.env.BANNER_LEFT}`
                },
                {
                    text: `${process.env.BANNER_CENTER}`
                },
                {
                    text: `${process.env.BANNER_RIGHT}`
                },
            ],
            [                
                {
                    text: `${process.env.CIRCLE_WHITE}`
                },
                {
                    text: `${process.env.CIRCLE_RED}`
                },
                {
                    text: `${process.env.CIRCLE_YELLOW}`
                },
            ]
        ]}
    });
    
});

// Adding commands
bot.onText(/\/sendprofileimage/, (msg) => {
    msg.text = `${process.env.BUTTON_CALL_TO_ACTION}`;
    processImage(msg);
});
