// stickyService.js — "sticky" messages that stay at the bottom of a channel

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

async function deleteOldMessage(channel, messageId) {
    if (!messageId) return;
    await channel.messages.delete(messageId).catch(() => {});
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
            createdBy,
            createdAt: Date.now(),
        };

        posting.add(key);
        try {
            const message = await channel.send(buildStickyPayload(record));
            record.messageId = message.id;

            await deleteOldMessage(channel, previous?.messageId);

            stickies[channel.id] = record;
            await persist(guildId);

            return { record, message };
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
                await deleteOldMessage(channel, record.messageId);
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
            await deleteOldMessage(channel, record.messageId);
            const message = await channel.send(buildStickyPayload(record));
            record.messageId = message.id;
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

    if (message.author?.id === client.user?.id && message.id === record.messageId) return;
    if (posting.has(key) || timers.has(key)) return;

    timers.set(key, setTimeout(() => {
        timers.delete(key);
        repostSticky(client, message.guildId, message.channelId).catch((error) => {
            logger.warn('Sticky repost crashed:', error);
        });
    }, REPOST_DELAY_MS));
}
