// stickyService.js — "sticky" messages that stay at the bottom of a channel

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder } from 'discord.js';
import { createEmbed } from '../utils/embeds.js';
import { getFromDb, setInDb } from '../utils/database/wrapper.js';
import { getStickiesKey } from '../utils/database/keys.js';
import { Mutex } from '../utils/mutex.js';
import { logger } from '../utils/logger.js';

/** Wait this long after a new message before re-posting the sticky (also rate-limits re-posts). */
const REPOST_DELAY_MS = 3000;

/** Side-bar color of text sticky embeds (#FEDE00). */
const STICKY_COLOR = 0xFEDE00;

/** Name of the webhook the bot creates in a channel to post stickies as their own sender. */
const WEBHOOK_NAME = 'Sticky Messages';

/** The Meraki logo used as the sticky sender's profile picture (src/assets/sticky-avatar.png). */
const AVATAR_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'sticky-avatar.png');
let avatarBuffer;          // undefined = not read yet, null = file missing
const avatarSynced = new Set(); // webhook ids that already have the logo as their picture

function loadStickyAvatar() {
    if (avatarBuffer === undefined) {
        try {
            avatarBuffer = fs.readFileSync(AVATAR_PATH);
        } catch (error) {
            avatarBuffer = null;
            logger.warn('Sticky avatar file not found, using the bot profile picture instead', { path: AVATAR_PATH, error: error?.message });
        }
    }
    return avatarBuffer;
}

const webhookCache = new Map(); // channelId -> Webhook
const loaded = new Map();   // guildId -> { [channelId]: record }
const loading = new Map();  // guildId -> Promise (dedupes first load)
const timers = new Map();   // `${guildId}:${channelId}` -> Timeout
const posting = new Set();  // `${guildId}:${channelId}` while the bot is (re)posting

const keyOf = (guildId, channelId) => `${guildId}:${channelId}`;

async function loadGuildStickies(guildId) {
    if (loaded.has(guildId)) {
        return loaded.get(guildId);
    }

    if (!loading.has(guildId)) {
        loading.set(guildId, (async () => {
            const data = await getFromDb(getStickiesKey(guildId), {});
            const map = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
            loaded.set(guildId, map);
            loading.delete(guildId);
            return map;
        })().catch((error) => {
            loading.delete(guildId);
            throw error;
        }));
    }

    return loading.get(guildId);
}

async function persist(guildId) {
    await setInDb(getStickiesKey(guildId), loaded.get(guildId) ?? {});
}

/**
 * What gets posted for a sticky. Everything is sent as an embed:
 *  - 'embed' stickies (from /embedbuilder) use the saved embed as-is
 *  - 'text' stickies (from /sticky message and /send message) are wrapped in a yellow embed with no title
 * Mentions are rendered but never ping, so re-posting doesn't notify people over and over.
 */
function buildStickyPayload(record) {
    if (record.type === 'embed' && record.embed) {
        return { embeds: [new EmbedBuilder(record.embed)], allowedMentions: { parse: [] } };
    }

    const embed = createEmbed({ description: record.content });
    embed.setColor(STICKY_COLOR);

    return { embeds: [embed], allowedMentions: { parse: [] } };
}

/** Sync check used by the messageDelete logger so sticky re-posts don't spam audit logs. */
export function isStickyMessage(guildId, channelId, messageId) {
    return loaded.get(guildId)?.[channelId]?.messageId === messageId;
}

export async function getSticky(guildId, channelId) {
    const stickies = await loadGuildStickies(guildId);
    return stickies[channelId] ?? null;
}

export async function listStickies(guildId) {
    const stickies = await loadGuildStickies(guildId);
    return Object.values(stickies);
}

/**
 * Finds (or creates) the bot's own webhook in a channel. Posting the sticky through a webhook
 * makes Discord treat it as a different sender, so it shows up as its own group instead of being
 * merged under the bot's other messages. Returns null if the bot can't use webhooks there.
 */
async function getStickyWebhook(client, channel) {
    if (typeof channel.fetchWebhooks !== 'function' || typeof channel.createWebhook !== 'function') {
        return null;
    }

    const cached = webhookCache.get(channel.id);
    if (cached) {
        return cached;
    }

    try {
        const hooks = await channel.fetchWebhooks();
        let hook = hooks.find((h) =>
            h.name === WEBHOOK_NAME
            && h.token
            && (h.owner?.id === client.user.id || h.applicationId === client.user.id),
        );

        const logo = loadStickyAvatar();

        if (!hook) {
            hook = await channel.createWebhook({
                name: WEBHOOK_NAME,
                ...(logo ? { avatar: logo } : {}),
                reason: 'Posts sticky messages as their own sender',
            });
            if (logo) avatarSynced.add(hook.id);
        } else if (logo && !avatarSynced.has(hook.id)) {
            // Older webhooks were made without the logo: set it once.
            try {
                await hook.edit({ avatar: logo, reason: 'Use the Meraki logo for sticky messages' });
                avatarSynced.add(hook.id);
            } catch (error) {
                logger.warn('Could not set the logo on the sticky webhook, using the bot profile picture instead', {
                    channelId: channel.id,
                    error: error?.message,
                    code: error?.code,
                });
            }
        }

        webhookCache.set(channel.id, hook);
        return hook;
    } catch (error) {
        logger.warn('Could not use a webhook for the sticky message (is Manage Webhooks missing?)', {
            channelId: channel.id,
            error: error?.message,
            code: error?.code,
        });
        return null;
    }
}

/** Display name for the sticky sender: the server's name (Discord blocks some words in webhook names). */
function stickySenderName(guild) {
    const cleaned = String(guild?.name || '')
        .replace(/discord|clyde|everyone|here|```/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
    return cleaned.length >= 2 ? cleaned : 'Sticky';
}

/** Fallback picture (only used if the logo could not be applied): the bot's own profile picture, never the server icon. */
function stickySenderAvatar(client) {
    return client.user.displayAvatarURL({ extension: 'png', size: 256 });
}

/**
 * Posts the sticky. Uses the webhook when possible; falls back to a normal bot message
 * (still works, but Discord will group it under the bot's other messages).
 */
async function postStickyMessage(client, channel, record) {
    const payload = buildStickyPayload(record);
    const hook = await getStickyWebhook(client, channel);

    if (hook) {
        try {
            const message = await hook.send({
                ...payload,
                username: stickySenderName(channel.guild),
                // When the logo is set on the webhook itself, don't override it per message.
                ...(avatarSynced.has(hook.id) ? {} : { avatarURL: stickySenderAvatar(client) }),
            });
            return { message, webhookId: hook.id };
        } catch (error) {
            webhookCache.delete(channel.id);
            logger.warn('Webhook send failed for sticky, falling back to a bot message', {
                channelId: channel.id,
                error: error?.message,
                code: error?.code,
            });
        }
    }

    const message = await channel.send(payload);
    return { message, webhookId: null };
}

async function deleteOldMessage(client, channel, record) {
    if (!record?.messageId) return;

    if (record.webhookId) {
        const hook = await getStickyWebhook(client, channel);
        if (hook && hook.id === record.webhookId) {
            try {
                await hook.deleteMessage(record.messageId);
                return;
            } catch {
                // fall through to a normal delete attempt
            }
        }
    }

    await channel.messages.delete(record.messageId).catch(() => {});
}

/**
 * Creates (or replaces) the sticky for a channel and posts it immediately.
 * @param {import('discord.js').Client} client
 * @param {object} options
 * @param {import('discord.js').TextBasedChannel} options.channel
 * @param {'text'|'embed'} options.type
 * @param {string} [options.content]   text stickies
 * @param {object} [options.embed]     embed JSON for embed stickies
 * @param {string} options.createdBy   user id
 */
export async function setSticky(client, { channel, type, content = null, embed = null, createdBy }) {
    const guildId = channel.guild.id;
    const key = keyOf(guildId, channel.id);

    return await Mutex.runExclusive(`stickies:${guildId}`, async () => {
        const stickies = await loadGuildStickies(guildId);
        const previous = stickies[channel.id];

        clearTimeout(timers.get(key));
        timers.delete(key);

        const record = {
            guildId,
            channelId: channel.id,
            type,
            content,
            embed,
            messageId: null,
            webhookId: null,
            createdBy,
            createdAt: Date.now(),
        };

        posting.add(key);
        try {
            const { message, webhookId } = await postStickyMessage(client, channel, record);
            record.messageId = message.id;
            record.webhookId = webhookId;

            await deleteOldMessage(client, channel, previous);

            stickies[channel.id] = record;
            await persist(guildId);

            return { record, message, viaWebhook: Boolean(webhookId) };
        } finally {
            posting.delete(key);
        }
    });
}

/** Removes the sticky from a channel. Returns false if there wasn't one. */
export async function removeSticky(client, guildId, channelId) {
    const key = keyOf(guildId, channelId);

    return await Mutex.runExclusive(`stickies:${guildId}`, async () => {
        const stickies = await loadGuildStickies(guildId);
        const record = stickies[channelId];
        if (!record) {
            return false;
        }

        clearTimeout(timers.get(key));
        timers.delete(key);

        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (channel) {
            posting.add(key);
            try {
                await deleteOldMessage(client, channel, record);
            } finally {
                posting.delete(key);
            }
        }

        delete stickies[channelId];
        await persist(guildId);

        return true;
    });
}

async function repostSticky(client, guildId, channelId) {
    const key = keyOf(guildId, channelId);

    await Mutex.runExclusive(`stickies:${guildId}`, async () => {
        const stickies = await loadGuildStickies(guildId);
        const record = stickies[channelId];
        if (!record) {
            return;
        }

        const channel = await client.channels.fetch(channelId).catch((error) => {
            if (error?.code === 10003) return 'gone';
            return null;
        });

        if (channel === 'gone') {
            delete stickies[channelId];
            await persist(guildId);
            logger.info('Removed sticky for deleted channel', { guildId, channelId });
            return;
        }

        if (!channel) {
            return;
        }

        posting.add(key);
        try {
            const previous = { messageId: record.messageId, webhookId: record.webhookId };
            await deleteOldMessage(client, channel, previous);

            const { message, webhookId } = await postStickyMessage(client, channel, record);
            record.messageId = message.id;
            record.webhookId = webhookId;
            await persist(guildId);
        } catch (error) {
            logger.warn('Failed to re-post sticky message', {
                guildId,
                channelId,
                error: error?.message,
                code: error?.code,
            });
        } finally {
            posting.delete(key);
        }
    });
}

/** Called for every new message; schedules a re-post if the channel has a sticky. */
export async function handleStickyMessage(message, client) {
    if (!message.guildId) return;

    const stickies = await loadGuildStickies(message.guildId);
    const record = stickies[message.channelId];
    if (!record) return;

    const key = keyOf(message.guildId, message.channelId);

    if (message.id === record.messageId) return;
    if (message.webhookId && message.webhookId === record.webhookId) return;
    if (posting.has(key) || timers.has(key)) return;

    timers.set(key, setTimeout(() => {
        timers.delete(key);
        repostSticky(client, message.guildId, message.channelId).catch((error) => {
            logger.warn('Sticky repost crashed:', error);
        });
    }, REPOST_DELAY_MS));
}
