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
import { sanitizeInput } from '../../utils/validation.js';
import { setSticky, removeSticky, listStickies } from '../../services/stickyService.js';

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
                        .setDescription('The sticky message. Type \\n for a new line.')
                        .setRequired(true)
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

        const message = sanitizeInput(interaction.options.getString('message'), 2000)
            .replace(/\\n/g, '\n')
            .trim();

        if (!message) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Message cannot be empty.',
            });
        }

        const memberPermissions = channel.permissionsFor(interaction.member);
        const botPermissions = channel.permissionsFor(interaction.guild.members.me);

        if (!memberPermissions?.has(PermissionFlagsBits.SendMessages)) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `You do not have permission to send messages in ${channel}.`,
            });
        }

        if (!botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I need **View Channel**, **Send Messages** and **Embed Links** in ${channel} to post a sticky message there.`,
            });
        }

        const { message: sentMessage, viaWebhook } = await setSticky(client, {
            channel,
            type: 'text',
            content: message,
            createdBy: interaction.user.id,
        });

        await logEvent({
            client,
            guild: interaction.guild,
            event: {
                action: 'Sticky Message Set',
                target: `${channel} (${channel.id})`,
                executor: `${interaction.user.tag} (${interaction.user.id})`,
                reason: message.length > 200 ? `${message.slice(0, 197)}...` : message,
                metadata: {
                    channelId: channel.id,
                    messageId: sentMessage.id,
                    moderatorId: interaction.user.id,
                },
            },
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [
                successEmbed(
                    'Sticky Message Set',
                    `Your message is now stuck to the bottom of ${channel}. [Jump to message](${sentMessage.url})\nUse \`/sticky remove\` to unstick it.${viaWebhook ? '' : '\n💡 Give me **Manage Webhooks** in that channel and the sticky will show as its own sender, separate from my other messages.'}`,
                ),
            ],
        });
    },
};
