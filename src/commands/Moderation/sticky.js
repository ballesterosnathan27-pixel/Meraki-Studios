import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
} from 'discord.js';
import { successEmbed, infoEmbed } from '../../utils/embeds.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { cleanMultilineText } from '../../utils/multiline.js';
import { removeSticky, listStickies, getSticky } from '../../services/stickyService.js';
import { buildStickyModal, checkStickyPermissions, applyStickyFromInteraction } from '../../services/stickySetupService.js';

const TEXT_CHANNEL_TYPES = [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
];

function resolveTargetChannel(interaction) {
    const selected = interaction.options.getChannel('channel');
    if (selected) {
        return selected;
    }

    if (!interaction.channel || !TEXT_CHANNEL_TYPES.includes(interaction.channel.type)) {
        return null;
    }

    return interaction.channel;
}

function previewOf(record) {
    if (record.type === 'embed') {
        const title = record.embed?.title || record.embed?.description || 'Embed';
        return `📋 Embed — ${String(title).slice(0, 60)}`;
    }
    const text = String(record.content || '').replace(/\s+/g, ' ');
    return text.length > 70 ? `${text.slice(0, 67)}...` : text;
}

export default {
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName('sticky')
        .setDescription('Keep a message stuck to the bottom of a channel.')
        .addSubcommand((subcommand) =>
            subcommand
                .setName('message')
                .setDescription('Stick a message to the bottom of a channel.')
                .addStringOption((option) =>
                    option
                        .setName('message')
                        .setDescription('The sticky message. Leave this empty to type it in a box that allows new lines.')
                        .setRequired(false)
                        .setMaxLength(2000),
                )
                .addChannelOption((option) =>
                    option
                        .setName('channel')
                        .setDescription('Channel to stick it in (defaults to the current channel)')
                        .addChannelTypes(...TEXT_CHANNEL_TYPES)
                        .setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('remove')
                .setDescription('Remove the sticky message from a channel.')
                .addChannelOption((option) =>
                    option
                        .setName('channel')
                        .setDescription('Channel to unstick (defaults to the current channel)')
                        .addChannelTypes(...TEXT_CHANNEL_TYPES)
                        .setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('list')
                .setDescription('List all sticky messages in this server.'),
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .setDMPermission(false),
    category: 'Moderation',
    abuseProtection: { maxAttempts: 8, windowMs: 60_000 },

    async execute(interaction, _config, client) {
        // /sticky message with no text typed: open a box that allows multiple lines
        if (interaction.options.getSubcommand() === 'message' && !interaction.options.getString('message')) {
            const targetChannel = resolveTargetChannel(interaction);
            if (!targetChannel) {
                return replyUserError(interaction, {
                    type: ErrorTypes.VALIDATION,
                    message: 'Choose a text channel or run this command in one.',
                });
            }

            const problem = checkStickyPermissions(interaction, targetChannel);
            if (problem) {
                return replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: problem });
            }

            const existing = await getSticky(interaction.guildId, targetChannel.id);
            return interaction.showModal(
                buildStickyModal(targetChannel, existing?.type === 'text' ? existing.content : ''),
            );
        }

        const deferSuccess = await InteractionHelper.safeDefer(interaction, {
            flags: MessageFlags.Ephemeral,
        });
        if (!deferSuccess) {
            logger.warn('Sticky interaction defer failed', {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'sticky',
            });
            return;
        }

        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'list') {
            const stickies = await listStickies(interaction.guildId);
            if (stickies.length === 0) {
                return InteractionHelper.safeEditReply(interaction, {
                    embeds: [infoEmbed('Sticky Messages', 'There are no sticky messages in this server yet.\nCreate one with `/sticky message`.')],
                });
            }

            const lines = stickies
                .slice(0, 25)
                .map((record) => `<#${record.channelId}> — ${previewOf(record)}`);

            return InteractionHelper.safeEditReply(interaction, {
                embeds: [infoEmbed(`Sticky Messages (${stickies.length})`, lines.join('\n'))],
            });
        }

        const channel = resolveTargetChannel(interaction);
        if (!channel) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Choose a text channel or run this command in one.',
            });
        }

        if (subcommand === 'remove') {
            const removed = await removeSticky(client, interaction.guildId, channel.id);
            if (!removed) {
                return replyUserError(interaction, {
                    type: ErrorTypes.VALIDATION,
                    message: `There is no sticky message in ${channel}.`,
                });
            }

            await logEvent({
                client,
                guild: interaction.guild,
                event: {
                    action: 'Sticky Message Removed',
                    target: `${channel} (${channel.id})`,
                    executor: `${interaction.user.tag} (${interaction.user.id})`,
                    metadata: { channelId: channel.id, moderatorId: interaction.user.id },
                },
            });

            return InteractionHelper.safeEditReply(interaction, {
                embeds: [successEmbed('Sticky Removed', `The sticky message in ${channel} has been removed.`)],
            });
        }

        const message = cleanMultilineText(interaction.options.getString('message'), 2000, { typedNewlines: true });

        if (!message) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Message cannot be empty.',
            });
        }

        return await applyStickyFromInteraction(interaction, client, channel, message);
    },
};
