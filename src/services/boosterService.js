// boosterService.js — thanks people who boost the server and shows the booster perks.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    PermissionFlagsBits,
    SectionBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
    ThumbnailBuilder,
} from 'discord.js';
import { getFromDb, setInDb } from '../utils/database/wrapper.js';
import { successEmbed } from '../utils/embeds.js';
import { InteractionHelper } from '../utils/interactionHelper.js';
import { ErrorTypes, replyUserError } from '../utils/errorHandler.js';
import { logger } from '../utils/logger.js';

// ============================ EDIT THESE ============================
export const PERKS_BUTTON_ID = 'booster_perks';

/** Yellow side-bar color of the cards (#FEDE00). */
const ACCENT_COLOR = 0xFEDE00;

/** Custom emojis (from your server). */
const SERVER_EMOJI = '<:Meraki_White:1571891184648060979>';
const STAR_EMOJI = { id: '1572207459450364005', name: 'star_white' };
const STAR_EMOJI_TEXT = '<:star_white:1572207459450364005>';

/** Should the booster be pinged in the thank-you message? */
const PING_BOOSTER = true;

/**
 * The two images of the perks message. The bot first looks for these files inside src/assets/
 * (permanent, recommended). If the files are not there, it falls back to the links below.
 * Discord upload links EXPIRE after a while, so please add the files to src/assets/.
 *   banner file: src/assets/booster-banner.png  (or .webp / .jpg / .gif)
 *   footer file: src/assets/booster-footer.gif  (or .png / .webp / .jpg)
 */
const BANNER_FALLBACK_URL = 'https://media.discordapp.net/attachments/1571886706167119953/1572153120920703037/meraki_studios_booster_perks_banner.png?ex=6b0d2731&is=6b0bd5b1&hm=7b1acf5b0381b5e44582da67569bdfc2631cd4336f371a4cb9f35421f3be8518&format=webp&quality=lossless&width=3072&height=976';
const FOOTER_FALLBACK_URL = 'https://media.discordapp.net/attachments/1571886706167119953/1572111175313920061/meraki_banner_black_2500x100.gif?ex=6b0d0020&is=6b0baea0&hm=7fc12571b7ba5f48d3ae0fc67e4436671989636d609252adc56b89e0e7adb5d3';

/** The text of the perks message. */
const DIVIDER = '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━';
export const PERKS_TEXT = `### ${STAR_EMOJI_TEXT}  Booster Perks
**1.** **Exclusive Booster Role**

* Receive a special role that recognizes your support for Meraki Studios.

${DIVIDER}
**2.** **Booster Recognition**

* Get featured in our supporter channel to recognize your support for the server.

${DIVIDER}
**3.** **Private Booster Lounge**

* Gain access to our exclusive booster category, which includes private text channels and voice channels reserved for server boosters.

${DIVIDER}
**4.** **Priority Support**

* Receive priority assistance with inquiries and concerns.
* Have your orders prioritized in the queue.

${DIVIDER}
**5.** **GIFs & Stickers Access**
Gain permission to send stickers and GIFs on all public channels.
${DIVIDER}
**6.** **Slowmode Bypass**

* Gain permission to send messages without waiting for the server's slowmode cooldown.

${DIVIDER}
**7.** **More Free Releases**

* Gain exclusive access to more free releases available only to server boosters.

${DIVIDER}
**8.** **Exclusive Booster Discounts**

* Enjoy the following discounts while your server boost remains active.

-#╰ The 15% and 5% discounts are available for as long as your server boost is active. The Buy One, Get One Free coupon can only be claimed once and will not be renewed if you boost the server again.

* 15% Discount on all premade items.
* 5% Discount on all custom items and orders.
* Buy One, Get One Free Coupon available for one time use on custom items or orders.`;

/** The thank-you line. {user} = the booster, {server} = the server name. */
function thankYouText(user, guild) {
    return `**🎉 A huge thank you to ${user}, for boosting ${SERVER_EMOJI}${guild.name}! Enjoy your new booster perks!**`;
}
// =====================================================================

const ASSET_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const DEDUPE_MS = 10 * 60 * 1000;
const recentThanks = new Map(); // `${guildId}:${userId}` -> timestamp

// ---------- settings (stored per server) ----------
const configKey = (guildId) => `temp:booster_config:${guildId}`;

export async function getBoosterConfig(guildId) {
    const data = await getFromDb(configKey(guildId), null);
    return {
        enabled: Boolean(data?.enabled),
        channelId: data?.channelId ?? null,
    };
}

async function saveBoosterConfig(guildId, config) {
    return await setInDb(configKey(guildId), config);
}

// ---------- images ----------
/** Uses src/assets/<name>.<ext> if it exists, otherwise the fallback link. */
function resolveImage(baseName, extensions, fallbackUrl) {
    for (const ext of extensions) {
        const fileName = `${baseName}.${ext}`;
        const filePath = path.join(ASSET_DIR, fileName);
        if (fs.existsSync(filePath)) {
            return { url: `attachment://${fileName}`, attachment: new AttachmentBuilder(filePath, { name: fileName }) };
        }
    }
    return { url: fallbackUrl, attachment: null };
}

// ---------- the thank-you message ----------
export function buildThankYouMessage(user, guild) {
    const avatar = user.displayAvatarURL({ extension: 'png', size: 256 });

    const container = new ContainerBuilder().setAccentColor(ACCENT_COLOR);

    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(thankYouText(user.toString(), guild)))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );

    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(PERKS_BUTTON_ID)
                .setLabel('Booster Perks')
                .setEmoji(STAR_EMOJI)
                .setStyle(ButtonStyle.Secondary),
        ),
    );

    return {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: PING_BOOSTER ? { users: [user.id] } : { parse: [] },
    };
}

// ---------- the perks message (only the person who clicked sees it) ----------
export function buildPerksMessage() {
    const banner = resolveImage('booster-banner', ['png', 'webp', 'jpg', 'jpeg', 'gif'], BANNER_FALLBACK_URL);
    const footer = resolveImage('booster-footer', ['gif', 'png', 'webp', 'jpg', 'jpeg'], FOOTER_FALLBACK_URL);

    const container = new ContainerBuilder().setAccentColor(ACCENT_COLOR);

    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
    );
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(PERKS_TEXT));
    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(footer.url)),
    );

    const files = [banner.attachment, footer.attachment].filter(Boolean);

    return {
        components: [container],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
        ...(files.length ? { files } : {}),
    };
}

export async function handlePerksButton(interaction) {
    try {
        await interaction.reply(buildPerksMessage());
    } catch (error) {
        logger.error('Could not show the booster perks', { error: error.message, userId: interaction.user?.id });
        if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({
                content: 'Sorry, the booster perks could not be shown right now. Please try again later.',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }
    }
}

// ---------- detecting boosts ----------
/** System message types Discord uses for "X just boosted the server". */
const BOOST_MESSAGE_TYPES = new Set([8, 9, 10, 11]);

export function isBoostSystemMessage(message) {
    return BOOST_MESSAGE_TYPES.has(message.type);
}

/** Posts the thank-you in the configured channel. Safe to call from both detection paths. */
export async function handleNewBooster(client, guild, user) {
    if (!guild || !user || user.bot) return false;

    const config = await getBoosterConfig(guild.id);
    if (!config.enabled || !config.channelId) return false;

    // The same boost can be seen twice (member update + system message): only thank once.
    const key = `${guild.id}:${user.id}`;
    const last = recentThanks.get(key);
    if (last && Date.now() - last < DEDUPE_MS) return false;
    recentThanks.set(key, Date.now());

    const channel = await guild.channels.fetch(config.channelId).catch(() => null);
    if (!channel?.isTextBased?.()) {
        logger.warn('Booster channel is missing', { guildId: guild.id, channelId: config.channelId });
        return false;
    }

    await channel.send(buildThankYouMessage(user, guild));
    logger.info('Thanked a new booster', { guildId: guild.id, userId: user.id });
    return true;
}

/** Called from messageCreate when Discord posts a boost system message. */
export async function handleBoostSystemMessage(message, client) {
    if (!message.guild || !isBoostSystemMessage(message)) return false;
    return await handleNewBooster(client, message.guild, message.author);
}

/** Called from guildMemberUpdate. Only reacts when the member just became a booster. */
export async function handleMemberUpdate(oldMember, newMember) {
    if (!newMember?.guild) return false;
    if (oldMember?.partial) return false; // we can't tell what changed
    if (oldMember?.premiumSince || !newMember.premiumSince) return false;
    return await handleNewBooster(newMember.client, newMember.guild, newMember.user);
}

// ---------- admin setup: /welcome booster ----------
export async function configureBooster(interaction) {
    const { guild, client, options } = interaction;

    const newChannel = options.getChannel('channel');
    const enabledOption = options.getBoolean('enabled');
    const test = options.getBoolean('test') ?? false;

    const current = await getBoosterConfig(guild.id);
    const channelId = newChannel?.id ?? current.channelId;

    if (!channelId) {
        return await replyUserError(interaction, {
            type: ErrorTypes.VALIDATION,
            message: 'Please choose a channel first, for example `/welcome booster channel:#boosters`.',
        });
    }

    const channel = newChannel ?? await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) {
        return await replyUserError(interaction, {
            type: ErrorTypes.VALIDATION,
            message: 'The saved booster channel no longer exists. Please choose a new one with the **channel** option.',
        });
    }

    const perms = channel.permissionsFor(guild.members.me);
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
        return await replyUserError(interaction, {
            type: ErrorTypes.PERMISSION,
            message: `I need **View Channel** and **Send Messages** in ${channel} to post booster messages there.`,
        });
    }

    const enabled = enabledOption ?? true;
    await saveBoosterConfig(guild.id, { enabled, channelId });

    if (test && enabled) {
        await channel.send(buildThankYouMessage(interaction.user, guild));
    }

    const lines = [
        `Channel: ${channel}`,
        `Status: ${enabled ? 'On' : 'Off'}`,
    ];
    if (test && enabled) lines.push('A test message was sent, using you as the booster.');
    if (enabled && !perms.has(PermissionFlagsBits.UseExternalEmojis)) {
        lines.push('Tip: give me **Use External Emojis** in that channel so the custom emojis show.');
    }

    return await InteractionHelper.safeEditReply(interaction, {
        embeds: [successEmbed('Booster Messages Updated', lines.join('\n'))],
    });
}
