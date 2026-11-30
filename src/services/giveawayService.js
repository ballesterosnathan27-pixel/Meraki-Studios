// giveawayService.js

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
    AttachmentBuilder, ContainerBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
    SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder, ThumbnailBuilder,
} from 'discord.js';
import { logger } from '../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../utils/errorHandler.js';
import { getColor, botConfig } from '../config/bot.js';
import { getEndedGiveaways, markGiveawayEnded } from '../utils/database.js';
import { checkRateLimit, getRateLimitStatus } from '../utils/rateLimiter.js';
import { logEvent, EVENT_TYPES } from './loggingService.js';

const GIVEAWAY_CONFIG = botConfig.giveaways || {};
const GIVEAWAY_INTERACTION_COOLDOWN = 1000;

function getGiveawayInteractionKey(userId, giveawayId) {
    return `giveaway:${userId}:${giveawayId}`;
}

export function parseDuration(durationString) {
    if (!durationString || typeof durationString !== 'string') {
        throw new TitanBotError(
            'Invalid duration format provided',
            ErrorTypes.VALIDATION,
            'Please provide a valid duration (e.g., 1h, 30m, 5d, 10s).',
            { durationString }
        );
    }

    const regex = /^(\d+)([hmds])$/i;
    const match = durationString.trim().match(regex);

    if (!match) {
        throw new TitanBotError(
            `Invalid duration format: ${durationString}`,
            ErrorTypes.VALIDATION,
            'Invalid duration format. Use: 1h, 30m, 5d, 10s (min: 10s, max: 30d)',
            { input: durationString }
        );
    }

    const amount = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();

    if (amount <= 0 || amount > 999) {
        throw new TitanBotError(
            `Duration amount out of range: ${amount}`,
            ErrorTypes.VALIDATION,
            'Duration amount must be between 1 and 999.',
            { amount, unit }
        );
    }

    let ms = 0;
    switch (unit) {
        case 's':
            ms = amount * 1000;
            break;
        case 'm':
            ms = amount * 60 * 1000;
            break;
        case 'h':
            ms = amount * 60 * 60 * 1000;
            break;
        case 'd':
            ms = amount * 24 * 60 * 60 * 1000;
            break;
        default:
            throw new TitanBotError(
                `Unknown duration unit: ${unit}`,
                ErrorTypes.VALIDATION,
                'Please use s (seconds), m (minutes), h (hours), or d (days).',
                { unit }
            );
    }

    const maxDuration = GIVEAWAY_CONFIG.maximumDuration ?? 30 * 24 * 60 * 60 * 1000;
    if (ms > maxDuration) {
        throw new TitanBotError(
            `Duration exceeds maximum: ${ms}ms > ${maxDuration}ms`,
            ErrorTypes.VALIDATION,
            `Maximum duration is ${Math.floor(maxDuration / (24 * 60 * 60 * 1000))} days.`,
            { requestedMs: ms, maxMs: maxDuration }
        );
    }

    const minDuration = GIVEAWAY_CONFIG.minimumDuration ?? 10 * 1000;
    if (ms < minDuration) {
        throw new TitanBotError(
            `Duration below minimum: ${ms}ms < ${minDuration}ms`,
            ErrorTypes.VALIDATION,
            `Minimum duration is ${Math.ceil(minDuration / 1000)} seconds.`,
            { requestedMs: ms, minMs: minDuration }
        );
    }

    return ms;
}

export function validatePrize(prize) {
    if (!prize || typeof prize !== 'string') {
        throw new TitanBotError(
            'Prize must be a non-empty string',
            ErrorTypes.VALIDATION,
            'Please provide a valid prize description.',
            { prize }
        );
    }

    const trimmed = prize.trim();
    if (trimmed.length === 0 || trimmed.length > 256) {
        throw new TitanBotError(
            `Prize length out of range: ${trimmed.length}`,
            ErrorTypes.VALIDATION,
            'Prize must be between 1 and 256 characters.',
            { length: trimmed.length }
        );
    }

    return trimmed;
}

export function validateWinnerCount(winnerCount) {
    const minimumWinners = GIVEAWAY_CONFIG.minimumWinners ?? 1;
    const maximumWinners = GIVEAWAY_CONFIG.maximumWinners ?? 10;

    if (!Number.isInteger(winnerCount) || winnerCount < minimumWinners || winnerCount > maximumWinners) {
        throw new TitanBotError(
            `Invalid winner count: ${winnerCount}`,
            ErrorTypes.VALIDATION,
            `Winner count must be between ${minimumWinners} and ${maximumWinners}.`,
            { winnerCount, minimumWinners, maximumWinners }
        );
    }
}

export function createGiveawayEmbed(giveaway, status, winners = []) {
    try {
        const statusEmoji = status === 'ended' ? '🎉' : status === 'reroll' ? '🔄' : '🎉';
        const isEnded = status === 'ended' || status === 'reroll';
        const color = isEnded ? getColor('giveaway.ended') : getColor('giveaway.active');
        
        const embed = new EmbedBuilder()
            .setTitle(`${statusEmoji} ${giveaway.prize}`)
            .setDescription('React with the button below to enter!')
            .setColor(color)
            .addFields(
                { name: '👤 Hosted by', value: `<@${giveaway.hostId}>`, inline: true },
                { name: '🏆 Winners', value: giveaway.winnerCount.toString(), inline: true },
                { name: '👥 Entries', value: giveaway.participants?.length?.toString() || '0', inline: true }
            );

        if (isEnded) {
            const winnerDisplay = winners.length > 0 
                ? winners.map(id => `<@${id}>`).join(', ')
                : 'No valid entries';
            embed.addFields({ name: '🎯 Winners', value: winnerDisplay, inline: false });
        } else {
            const endTime = giveaway.endsAt || giveaway.endTime;
            embed.addFields({ name: '⏰ Ends', value: `<t:${Math.floor(endTime / 1000)}:R>`, inline: false });
        }

        embed.setTimestamp();
        
        return embed;
    } catch (error) {
        logger.error('Error creating giveaway embed:', error);
        throw new TitanBotError(
            'Failed to create giveaway embed',
            ErrorTypes.UNKNOWN,
            'An internal error occurred while formatting the giveaway.',
            { error: error.message }
        );
    }
}

export function createGiveawayButtons(ended = false) {
    try {
        const row = new ActionRowBuilder();

        if (ended) {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('giveaway_reroll')
                    .setLabel('🎲 Reroll')
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(false),
                new ButtonBuilder()
                    .setCustomId('giveaway_view')
                    .setLabel('👁️ View Winners')
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(false)
            );
        } else {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('giveaway_join')
                    .setLabel('🎉 Join')
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(false),
                new ButtonBuilder()
                    .setCustomId('giveaway_end')
                    .setLabel('🛑 End')
                    .setStyle(ButtonStyle.Danger)
                    .setDisabled(false)
            );
        }

        return row;
    } catch (error) {
        logger.error('Error creating giveaway buttons:', error);
        throw new TitanBotError(
            'Failed to create giveaway buttons',
            ErrorTypes.UNKNOWN,
            'An internal error occurred while creating interactive buttons.',
            { error: error.message }
        );
    }
}


// ====================== GIVEAWAY CARD (same style as the /review card) ======================
const GIFT_EMOJI = '<:gift:1576863536271859792>';
const CARD_COLOR = 0xFEDE00;
const ASSET_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const DEFAULT_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';
export const GIVEAWAY_BANNER_PREFIX = 'giveaway-banner';

// ---------- ready-made prizes + banner templates (the choices in /giveaway create) ----------
// To add another one: put its banner image in src/assets/ and add a line here.
const TAG_EMOJI = '<:tag:1576810116450099210>';
export const GIVEAWAY_PRESETS = [
    { key: '5',  label: '5% Discount',  prize: `${TAG_EMOJI} 5% discount`,  bannerFile: 'giveaway-5-percent.png' },
    { key: '10', label: '10% Discount', prize: `${TAG_EMOJI} 10% discount`, bannerFile: 'giveaway-10-percent.png' },
];

export function findPresetByKey(key) {
    return GIVEAWAY_PRESETS.find(p => p.key === String(key)) ?? null;
}

/** The preset whose prize text matches what was chosen (so the matching banner can be used). */
export function findPresetForPrize(prize) {
    const normalise = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    return GIVEAWAY_PRESETS.find(p => normalise(p.prize) === normalise(prize)) ?? null;
}

/** Reads a preset's banner image from src/assets. Returns { buffer, name } or null if the file is missing. */
export function getPresetBanner(preset) {
    if (!preset) return null;
    const full = path.join(ASSET_DIR, preset.bannerFile);
    if (!fs.existsSync(full)) return null;
    return { buffer: fs.readFileSync(full), name: `${GIVEAWAY_BANNER_PREFIX}${path.extname(preset.bannerFile)}` };
}

/** Downloads a banner from a typed link so it never expires. Returns { buffer, name }. */
export async function downloadBannerFromUrl(url) {
    let parsed;
    try {
        parsed = new URL(String(url).trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('bad protocol');
    } catch {
        throw new TitanBotError('Invalid banner URL', ErrorTypes.VALIDATION,
            'That banner link is not a valid web address (it must start with https://).', { url });
    }

    let res;
    try {
        res = await fetch(parsed, { signal: AbortSignal.timeout(15_000) });
    } catch (error) {
        throw new TitanBotError(`Banner download failed: ${error.message}`, ErrorTypes.VALIDATION,
            'I could not download that banner link. Check it, or upload the image instead.', { url });
    }
    if (!res.ok) {
        throw new TitanBotError(`Banner download returned ${res.status}`, ErrorTypes.VALIDATION,
            'I could not download that banner (the link may have expired). Try uploading the image instead.', { url, status: res.status });
    }

    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const extMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
    if (!extMap[type]) {
        throw new TitanBotError(`Banner link is not an image: ${type}`, ErrorTypes.VALIDATION,
            'That link is not a PNG, JPG, WEBP or GIF image.', { url, type });
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > 8 * 1024 * 1024) {
        throw new TitanBotError('Banner too large', ErrorTypes.VALIDATION,
            'The banner must be smaller than 8 MB.', { size: buffer.length });
    }
    return { buffer, name: `${GIVEAWAY_BANNER_PREFIX}.${extMap[type]}` };
}

function localAsset(baseName, exts) {
    for (const ext of exts) {
        const file = `${baseName}.${ext}`;
        const full = path.join(ASSET_DIR, file);
        if (fs.existsSync(full)) return { name: file, full };
    }
    return null;
}

/**
 * Files that must be uploaded together with a NEW giveaway message.
 * (Edits keep the files that are already on the message.)
 *   banner: the image the host picked (bannerBuffer/bannerName), else src/assets/giveaway-banner.*
 *   footer: src/assets/giveaway-footer.gif
 */
export function getGiveawayFiles({ bannerBuffer, bannerName } = {}) {
    const files = [];
    if (bannerBuffer && bannerName) {
        files.push(new AttachmentBuilder(bannerBuffer, { name: bannerName }));
    } else {
        const def = localAsset(GIVEAWAY_BANNER_PREFIX, ['png', 'webp', 'jpg', 'jpeg', 'gif']);
        if (def) files.push(new AttachmentBuilder(def.full, { name: def.name }));
    }
    const footer = localAsset('giveaway-footer', ['gif', 'png', 'webp']);
    if (footer) files.push(new AttachmentBuilder(footer.full, { name: footer.name }));
    return files;
}

/** Name of the banner file stored on a giveaway (set when it is created). */
function bannerFileFor(giveaway) {
    if (giveaway.bannerFile) return giveaway.bannerFile;
    const def = localAsset(GIVEAWAY_BANNER_PREFIX, ['png', 'webp', 'jpg', 'jpeg', 'gif']);
    return def ? def.name : null;
}

/**
 * status: 'active' | 'ended' | 'reroll'.  Returns the options for channel.send() / message.edit().
 */
export function buildGiveawayMessage(giveaway, status = 'active', winners = [], urlFor = (name) => `attachment://${name}`) {
    const isEnded = status === 'ended' || status === 'reroll';
    const count = Number(giveaway.winnerCount) || 1;
    const entries = new Set(giveaway.participants || []).size;
    const endMs = Number(giveaway.endsAt || giveaway.endTime);
    const unix = Math.floor(endMs / 1000);
    const hostName = String(giveaway.hostName || 'Unknown').slice(0, 60);
    const avatar = giveaway.hostAvatar || DEFAULT_AVATAR;
    const winnerLabel = count === 1 ? 'Winner' : 'Winners';

    const winnersValue = isEnded
        ? (winners.length ? winners.map(id => `<@${id}>`).join(', ') : 'No valid entries')
        : String(count);

    const container = new ContainerBuilder().setAccentColor(CARD_COLOR);

    // 1. banner + line
    const banner = bannerFileFor(giveaway);
    const bannerUrl = banner ? urlFor(banner) : null;
    if (bannerUrl) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bannerUrl)),
        );
    }
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    // 2. details, host picture on the side
    const text = [
        `### ${GIFT_EMOJI} Giveaway`,
        `**Giveaway:** ${giveaway.prize}`,
        `**Entries:** ${entries}`,
        `**${winnerLabel}:** ${winnersValue}`,
    ].join('\n');
    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );

    // 3. "Ends ..." on the left, "Hosted by" on the right (a button that opens the host's profile)
    const endsText = isEnded
        ? `**Ended:** <t:${unix}:R> (<t:${unix}:f>)`
        : `**Ends:** <t:${unix}:R> (<t:${unix}:f>)`;
    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(endsText))
            .setButtonAccessory(
                new ButtonBuilder()
                    .setLabel(`Hosted by: ${hostName}`)
                    .setURL(`https://discord.com/users/${giveaway.hostId}`)
                    .setStyle(ButtonStyle.Link),
            ),
    );

    // 4. the green enter button while the giveaway is running. Once it has ended the card has no
    //    buttons at all (use /giveaway reroll to pick new winners).
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    if (!isEnded) {
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('giveaway_join').setLabel('🎉 Enter Giveaway').setStyle(ButtonStyle.Success),
            ),
        );
    }

    // 5. footer
    const footer = localAsset('giveaway-footer', ['gif', 'png', 'webp']);
    const footerUrl = footer ? urlFor(footer.name) : null;
    if (footerUrl) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(footerUrl)),
        );
    }

    return {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }, // show mentions without pinging
    };
}

/**
 * Rebuild the files that are on a message (banner + footer) so they can be uploaded again.
 * Re-uploading is the reliable way to edit a card: the new card always finds its images.
 */
async function reuploadMessageFiles(message) {
    const files = [];
    for (const att of message.attachments.values()) {
        const local = path.join(ASSET_DIR, att.name);
        if (fs.existsSync(local)) {
            files.push(new AttachmentBuilder(local, { name: att.name }));
            continue;
        }
        const res = await fetch(att.url);
        if (!res.ok) throw new Error(`Could not download ${att.name} (${res.status})`);
        files.push(new AttachmentBuilder(Buffer.from(await res.arrayBuffer()), { name: att.name }));
    }
    return files;
}

let lastEditError = null;
/** The reason the last card update failed (null if it worked). Shown to admins so it can be fixed. */
export function getLastEditError() { return lastEditError; }

/**
 * Edit an existing giveaway message so the card shows the new entries / winners while KEEPING
 * its banner and footer. Never throws.
 *
 * The first attempt is the plain edit: the new card is sent with no attachment information at
 * all, so Discord keeps the pictures already on the message (this is exactly how the review
 * card's vote buttons work). Each attempt is checked, and if the pictures went missing the next
 * (more forceful) way is tried.
 *
 * Returns true when the full card (with pictures) was updated, 'degraded' when only a card
 * without pictures could be saved, and false when nothing worked.
 */
export async function editGiveawayMessage(message, giveaway, status, winners = []) {
    const base = (urlFor) => buildGiveawayMessage(giveaway, status, winners, urlFor);
    const existing = [...message.attachments.values()];
    const urlByName = new Map(existing.map(a => [a.name, a.url]));

    const attempts = [
        // 1. plain edit: the pictures already on the message are kept by Discord
        ['plain edit', async () => base()],
        // 2. upload the banner and footer again together with the new card
        ['re-upload files', async () => ({ ...base(), files: await reuploadMessageFiles(message) })],
        // 3. explicitly list the files to keep
        ['keep files', async () => ({ ...base(), attachments: existing.map(a => ({ id: a.id, filename: a.name })) })],
        // 4. keep the files and point at their links
        ['keep files by link', async () => ({
            ...base(name => urlByName.get(name) ?? null),
            attachments: existing.map(a => ({ id: a.id, filename: a.name })),
        })],
    ];

    const errors = [];
    for (const [label, makePayload] of attempts) {
        try {
            const edited = await message.edit(await makePayload());

            // The pictures must still be there (when the message had any).
            const kept = edited?.attachments?.size ?? existing.length;
            if (existing.length > 0 && kept < existing.length) {
                throw new Error(`pictures went missing (${kept}/${existing.length} files kept)`);
            }

            lastEditError = null;
            if (errors.length) logger.warn(`Giveaway card updated using "${label}" after: ${errors.join(' || ')}`);
            return true;
        } catch (error) {
            const detail = `${label}: ${error?.message} ${JSON.stringify(error?.rawError?.errors ?? error?.rawError ?? {})}`;
            errors.push(detail);
            logger.error(`Giveaway card update failed (${detail})`);
        }
    }

    // Last resort: a card without pictures, so entries / winners still update.
    try {
        await message.edit({ ...base(() => null), attachments: [] });
        lastEditError = errors.join(' || ');
        return 'degraded';
    } catch (error) {
        lastEditError = `${errors.join(' || ')} || no pictures: ${error?.message}`;
        logger.error(`Giveaway card update failed completely (${lastEditError})`);
        return false;
    }
}

// ====================== WINNER ANNOUNCEMENT ======================
const SUPPORT_URL = 'https://discord.com/channels/1571531373267779704/1571533963879518359';

export function buildWinnerAnnouncement(giveaway, winners) {
    const mentions = winners.map(id => `<@${id}>`).join(', ');
    const embed = new EmbedBuilder()
        .setColor(CARD_COLOR)
        .setDescription(
            `🎉 **Congratulations ${mentions} on winning a _${giveaway.prize}_!**\n` +
            `╰ [__Contact Support__](${SUPPORT_URL}) to claim your prize.`,
        );
    return { embeds: [embed], allowedMentions: { parse: [] } };
}

/** Sends the winner message (or edits the earlier one on a reroll). Returns the message id. */
export async function announceWinners(channel, giveaway, winners, existingMessage = null) {
    const payload = buildWinnerAnnouncement(giveaway, winners);
    if (existingMessage) {
        await existingMessage.edit({ ...payload, content: null });
        return existingMessage.id;
    }
    const sent = await channel.send(payload);
    return sent.id;
}

// ====================== END ON TIME ======================
const endTimers = new Map();
const MAX_TIMER = 2 ** 31 - 1;

/** Ends the giveaway the moment its time is up (the every-minute check is only a safety net). */
export function scheduleGiveawayEnd(client, giveaway) {
    const key = giveaway.messageId;
    if (endTimers.has(key)) clearTimeout(endTimers.get(key));
    const delay = Number(giveaway.endsAt || giveaway.endTime) - Date.now();
    if (!Number.isFinite(delay) || delay > MAX_TIMER) return; // far away: the minute check will handle it
    const timer = setTimeout(() => {
        endTimers.delete(key);
        checkGiveaways(client).catch(err => logger.error('Timed giveaway end failed:', err));
    }, Math.max(delay, 0) + 400);
    timer.unref?.();
    endTimers.set(key, timer);
}

export function selectWinners(participants, winnerCount) {
    if (!Array.isArray(participants) || participants.length === 0) {
        return [];
    }

    const uniqueParticipants = [...new Set(participants)];

    if (!Number.isInteger(winnerCount) || winnerCount < 1) {
        throw new TitanBotError(
            'Invalid winner count for selection',
            ErrorTypes.VALIDATION,
            'Winner count must be at least 1.',
            { winnerCount }
        );
    }

    const requested = Math.min(winnerCount, uniqueParticipants.length);
    
    try {
        
        const shuffled = [...uniqueParticipants];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = crypto.randomInt(i + 1);
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled.slice(0, requested);
    } catch (error) {
        logger.error('Error selecting winners:', error);
        throw new TitanBotError(
            'Failed to select winners',
            ErrorTypes.UNKNOWN,
            'An error occurred while selecting winners.',
            { error: error.message, participantCount: participants.length }
        );
    }
}

export function isUserRateLimited(userId, giveawayId) {
    const status = getRateLimitStatus(
        getGiveawayInteractionKey(userId, giveawayId),
        GIVEAWAY_INTERACTION_COOLDOWN,
    );
    return status.attempts >= 1 && status.remaining > 0;
}

export async function recordUserInteraction(userId, giveawayId) {
    await checkRateLimit(
        getGiveawayInteractionKey(userId, giveawayId),
        1,
        GIVEAWAY_INTERACTION_COOLDOWN,
    );
}

export async function endGiveaway(client, giveaway, guildId, endedBy) {
    try {
        if (!giveaway) {
            throw new TitanBotError(
                'Giveaway object is null or undefined',
                ErrorTypes.VALIDATION,
                'Cannot end a non-existent giveaway.',
                { giveaway }
            );
        }

        if (giveaway.ended === true || giveaway.isEnded === true) {
            throw new TitanBotError(
                `Giveaway ${giveaway.messageId} is already ended`,
                ErrorTypes.VALIDATION,
                'This giveaway has already ended.',
                { giveawayId: giveaway.messageId, status: 'already_ended' }
            );
        }

        const participants = giveaway.participants || [];
        const winners = selectWinners(participants, giveaway.winnerCount || 1);

        const updatedGiveaway = {
            ...giveaway,
            ended: true,
            isEnded: true,
            winnerIds: winners,
            endedAt: new Date().toISOString(),
            endedBy: endedBy,
            participantCount: participants.length
        };

        logger.info(`Ending giveaway ${giveaway.messageId}: selected ${winners.length} winners from ${participants.length} entries`);

        return {
            giveaway: updatedGiveaway,
            winners: winners,
            participantCount: participants.length
        };
    } catch (error) {
        if (error instanceof TitanBotError) {
            logger.debug(`Giveaway end validation error: ${error.message}`, error.context || {});
            throw error;
        }
        logger.error('Error ending giveaway:', error);
        throw new TitanBotError(
            'Failed to end giveaway',
            ErrorTypes.UNKNOWN,
            'An error occurred while ending the giveaway.',
            { error: error.message, giveawayId: giveaway?.messageId }
        );
    }
}

let checkRunning = false;
let checkAgain = false;

export async function checkGiveaways(client) {
  if (checkRunning) { checkAgain = true; return; }
  checkRunning = true;
  try {
    do {
      checkAgain = false;
      await runGiveawayCheck(client);
    } while (checkAgain);
  } finally {
    checkRunning = false;
  }
}

async function runGiveawayCheck(client) {
  try {
    if (!client.db) {
      logger.warn('Database not available for giveaway check');
      return;
    }

    const endedGiveaways = await getEndedGiveaways(client);
    
    if (endedGiveaways.length === 0) {
      return;
    }

    logger.info(`Processing ${endedGiveaways.length} ended giveaways`);

    for (const giveawayRecord of endedGiveaways) {
      try {
        const { id: giveawayId, guild_id: guildId, message_id: messageId, data: giveawayData } = giveawayRecord;
        const giveaway = typeof giveawayData === 'string' ? JSON.parse(giveawayData) : giveawayData;

        const guild = client.guilds.cache.get(guildId);
        if (!guild) {
          logger.debug(`Guild ${guildId} not found, skipping giveaway ${messageId}`);
          continue;
        }

        const channel = await guild.channels.fetch(giveaway.channelId).catch(() => null);
        if (!channel) {
          logger.debug(`Channel ${giveaway.channelId} not found for giveaway ${messageId}`);
          continue;
        }

        const message = await channel.messages.fetch(messageId).catch(() => null);
        if (!message) {
          logger.debug(`Message ${messageId} not found for giveaway in channel ${giveaway.channelId}`);
          continue;
        }

        const participants = giveaway.participants || [];
        const winners = selectWinners(participants, giveaway.winnerCount || 1);

        const winnerMentions = winners.length > 0
          ? winners.map(id => `<@${id}>`).join(', ')
          : 'No valid entries!';


        await editGiveawayMessage(message, giveaway, 'ended', winners);

        giveaway.ended = true;
        giveaway.isEnded = true;
        giveaway.winnerIds = winners;
        giveaway.endedAt = new Date().toISOString();

        const markedSuccess = await markGiveawayEnded(client, giveawayId, giveaway);
        if (!markedSuccess) {
          logger.warn(`Failed to mark giveaway ${messageId} as ended in database`);
        }

        if (winners.length > 0) {
          const winnerPingMsgId = await announceWinners(channel, giveaway, winners);
          giveaway.winnerPingMessageId = winnerPingMsgId;
          await markGiveawayEnded(client, giveawayId, giveaway);

          try {
            await logEvent({
              client,
              guildId,
              eventType: EVENT_TYPES.GIVEAWAY_WINNER,
              data: {
                description: `Giveaway ended with ${winners.length} winner(s)`,
                channelId: channel.id,
                fields: [
                  {
                    name: '🎁 Prize',
                    value: giveaway.prize || 'Mystery Prize!',
                    inline: true
                  },
                  {
                    name: '🏆 Winners',
                    value: winners.map(id => `<@${id}>`).join(', '),
                    inline: false
                  },
                  {
                    name: '👥 Entries',
                    value: participants.length.toString(),
                    inline: true
                  }
                ]
              }
            });
          } catch (error) {
            logger.debug('Error logging giveaway winner:', error);
          }
        } else {
          await channel.send({ content: `The giveaway for **${giveaway.prize}** has ended with no valid entries.` });
        }

        logger.info(`Ended giveaway ${messageId} in guild ${guildId}`);
      } catch (error) {
        logger.error(`Error processing giveaway:`, error);
      }
    }
  } catch (error) {
    logger.error('Error checking giveaways:', error);
  }
}