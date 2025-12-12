import TelegramBot from 'node-telegram-bot-api'
import axios from 'axios';
import Jimp from 'jimp';
import { emitN8nEvent } from './n8n';
const fs = require('fs');
require('dotenv').config();
// Set the value below in the .env file with the Telegram token you receive from @BotFather
const token: string = `${process.env.BOT_TOKEN}`;
const bot: TelegramBot = new TelegramBot(token, {polling: true});

type Audience = 'community' | 'broadcast' | 'unknown';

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

async function emitAdminPackageEvent(event: string, base: Record<string, unknown>): Promise<void> {
    const chatType = base.chatType as string | undefined;
    const audience = audienceFromChatType(chatType);
    if (!enabledForAudience(audience)) return;
    await emitN8nEvent(event, {
        ...base,
        audience,
        package: 'admin+content-ops',
        version: '1.0.0',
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

    const wasInChat = oldStatus && oldStatus !== 'left' && oldStatus !== 'kicked';
    const isInChat = newStatus && newStatus !== 'left' && newStatus !== 'kicked';

    if (!wasInChat && isInChat) {
        await emitAdminPackageEvent('admin.on_bot_added_to_chat', { ...base, ...ctx });

        // Content ops bootstrap (provisioning, calendars, templates, etc. via n8n)
        await emitAdminPackageEvent('content.ops.workspace_provision_requested', { ...base, ...ctx });
        return;
    }

    if (!isAdminStatus(oldStatus) && isAdminStatus(newStatus)) {
        await emitAdminPackageEvent('admin.on_bot_promoted_to_admin', { ...base, ...ctx });

        // Rights check is critical for broadcast channels; also valuable for community moderation.
        await emitAdminPackageEvent('content.ops.post_rights_verified', { ...base, ...ctx });
        return;
    }

    if (isAdminStatus(oldStatus) && !isAdminStatus(newStatus) && isInChat) {
        await emitAdminPackageEvent('admin.on_admin_removed_or_permissions_changed', { ...base, ...ctx });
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

    if (!isAdminStatus(oldStatus) && isAdminStatus(newStatus)) {
        await emitAdminPackageEvent('admin.on_new_admin_addition', { ...base, ...ctx });
        return;
    }

    await emitAdminPackageEvent('admin.on_admin_removed_or_permissions_changed', { ...base, ...ctx });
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
            await emitAdminPackageEvent('admin.on_pinned_message_changed', {
                ...base,
                ...ctx,
                pinned: {
                    message_id: (msg as any).pinned_message?.message_id,
                    text: (msg as any).pinned_message?.text,
                },
            });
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

            if ((msg as any).migrate_to_chat_id || (msg as any).migrate_from_chat_id) {
                await emitAdminPackageEvent('admin.on_chat_migration_to_supergroup', {
                    ...base,
                    ...ctx,
                    migrate_to_chat_id: (msg as any).migrate_to_chat_id,
                    migrate_from_chat_id: (msg as any).migrate_from_chat_id,
                });
                return;
            }

            await emitAdminPackageEvent('admin.on_chat_settings_changed', {
                ...base,
                ...ctx,
                new_chat_title: (msg as any).new_chat_title,
                new_chat_photo: Boolean((msg as any).new_chat_photo),
                delete_chat_photo: Boolean((msg as any).delete_chat_photo),
            });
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
