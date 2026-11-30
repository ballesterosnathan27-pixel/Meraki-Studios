import { SlashCommandBuilder, PermissionFlagsBits, PermissionsBitField, ChannelType, MessageFlags } from 'discord.js';
import { errorEmbed, successEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../../utils/errorHandler.js';
import { saveGiveaway } from '../../../utils/giveaways.js';
import { 
    parseDuration, 
    validatePrize, 
    validateWinnerCount,
    buildGiveawayMessage,
    getGiveawayFiles,
    GIVEAWAY_BANNER_PREFIX,
    findPresetByKey,
    findPresetForPrize,
    getPresetBanner,
    downloadBannerFromUrl,
    scheduleGiveawayEnd
} from '../../../services/giveawayService.js';
import { logEvent, EVENT_TYPES } from '../../../services/loggingService.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';

import { botConfig } from '../../../config/bot.js';

const GIVEAWAY_MIN_WINNERS = botConfig.giveaways?.minimumWinners ?? 1;
const GIVEAWAY_MAX_WINNERS = botConfig.giveaways?.maximumWinners ?? 10;

export default {
    async execute(interaction) {
        // Defer up front: sending the giveaway message + DB write can exceed the 3s window
        await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });

        if (!interaction.inGuild()) {
            throw new TitanBotError(
                'Giveaway command used outside guild',
                ErrorTypes.VALIDATION,
                'This command can only be used in a server.',
                { userId: interaction.user.id }
            );
        }

        if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
            throw new TitanBotError(
                'User lacks ManageGuild permission',
                ErrorTypes.PERMISSION,
                "You need the 'Manage Server' permission to start a giveaway.",
                { userId: interaction.user.id, guildId: interaction.guildId }
            );
        }

        logger.info(`Giveaway creation started by ${interaction.user.tag} in guild ${interaction.guildId}`);

        const durationString = interaction.options.getString("duration");
        const winnerCount = interaction.options.getInteger("winners");
        const prize = interaction.options.getString("prize");
        const targetChannel = interaction.options.getChannel("channel") || interaction.channel;

        // Custom banner: download the image so it never expires, and re-upload it with the message.
        const bannerOption = interaction.options.getAttachment("banner");
        let bannerBuffer = null;
        let bannerName = null;
        if (bannerOption) {
            const type = (bannerOption.contentType || '').split(';')[0];
            const extMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
            if (!extMap[type]) {
                throw new TitanBotError('Banner is not an image', ErrorTypes.VALIDATION,
                    'The banner must be a PNG, JPG, WEBP or GIF image.', { type });
            }
            if (bannerOption.size > 8 * 1024 * 1024) {
                throw new TitanBotError('Banner too large', ErrorTypes.VALIDATION,
                    'The banner must be smaller than 8 MB.', { size: bannerOption.size });
            }
            const res = await fetch(bannerOption.url);
            if (!res.ok) {
                throw new TitanBotError('Banner download failed', ErrorTypes.VALIDATION,
                    'I could not download that banner image. Please try again.', { status: res.status });
            }
            bannerBuffer = Buffer.from(await res.arrayBuffer());
            bannerName = `${GIVEAWAY_BANNER_PREFIX}.${extMap[type]}`;
        }

        // No upload? Then a typed link, then the template that was picked, then the banner that
        // matches a ready-made prize (like "5% discount"). Anything the host uploads always wins.
        if (!bannerBuffer) {
            const bannerUrl = interaction.options.getString("banner_url");
            const templateKey = interaction.options.getString("template");

            if (bannerUrl) {
                const downloaded = await downloadBannerFromUrl(bannerUrl);
                bannerBuffer = downloaded.buffer;
                bannerName = downloaded.name;
            } else {
                const preset = templateKey ? findPresetByKey(templateKey) : findPresetForPrize(prize);
                const presetBanner = getPresetBanner(preset);
                if (presetBanner) {
                    bannerBuffer = presetBanner.buffer;
                    bannerName = presetBanner.name;
                }
            }
        }

        const durationMs = parseDuration(durationString);
        validateWinnerCount(winnerCount);
        const prizeName = validatePrize(prize);

        if (!targetChannel.isTextBased()) {
            throw new TitanBotError(
                'Target channel is not text-based',
                ErrorTypes.VALIDATION,
                'The channel must be a text channel.',
                { channelId: targetChannel.id, channelType: targetChannel.type }
            );
        }

        const endTime = Date.now() + durationMs;

        const initialGiveawayData = {
            messageId: "placeholder",
            channelId: targetChannel.id,
            guildId: interaction.guildId,
            prize: prizeName,
            hostId: interaction.user.id,
            hostName: interaction.member?.displayName || interaction.user.globalName || interaction.user.username,
            hostAvatar: interaction.user.displayAvatarURL({ extension: 'png', size: 256 }),
            bannerFile: bannerName,
            endTime: endTime,
            endsAt: endTime,
            winnerCount: winnerCount,
            participants: [],
            isEnded: false,
            ended: false,
            createdAt: new Date().toISOString()
        };

        const giveawayMessage = await targetChannel.send({
            ...buildGiveawayMessage(initialGiveawayData, "active"),
            files: getGiveawayFiles({ bannerBuffer, bannerName }),
        });

        initialGiveawayData.messageId = giveawayMessage.id;
        const saved = await saveGiveaway(
            interaction.client,
            interaction.guildId,
            initialGiveawayData,
        );

        if (!saved) {
            logger.warn(`Failed to save giveaway to database: ${giveawayMessage.id}`);
        }

        // End it right on time (no waiting for the every-minute check).
        scheduleGiveawayEnd(interaction.client, initialGiveawayData);

        try {
            await logEvent({
                client: interaction.client,
                guildId: interaction.guildId,
                eventType: EVENT_TYPES.GIVEAWAY_CREATE,
                data: {
                    description: `Giveaway created: ${prizeName}`,
                    channelId: targetChannel.id,
                    userId: interaction.user.id,
                    fields: [
                        {
                            name: 'Prize',
                            value: prizeName,
                            inline: true
                        },
                        {
                            name: 'Winners',
                            value: winnerCount.toString(),
                            inline: true
                        },
                        {
                            name: 'Duration',
                            value: durationString,
                            inline: true
                        },
                        {
                            name: 'Channel',
                            value: targetChannel.toString(),
                            inline: true
                        }
                    ]
                }
            });
        } catch (logError) {
            logger.debug('Error logging giveaway creation event:', logError);
        }

        logger.info(`Giveaway created successfully: ${giveawayMessage.id} in ${targetChannel.name}`);

        await InteractionHelper.safeReply(interaction, {
            embeds: [
                successEmbed(
                    `Giveaway Started! 🎉`,
                    `A new giveaway for **${prizeName}** has been started in ${targetChannel} and will end in **${durationString}**.`,
                ),
            ],
            flags: MessageFlags.Ephemeral,
        });
    },
};