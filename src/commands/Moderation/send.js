import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
} from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { sanitizeInput } from '../../utils/validation.js';
import { cleanMultilineText } from '../../utils/multiline.js';
import { setSticky } from '../../services/stickyService.js';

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

export default {
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName('send')
        .setDescription('Send messages as the bot.')
        .addSubcommand((subcommand) =>
            subcommand
                .setName('message')
                .setDescription('Send a plain message as the bot.')
                .addStringOption((option) =>
                    option
                        .setName('message')
                        .setDescription('The message to send. Type \\n for a new line.')
                        .setRequired(true)
                        .setMaxLength(2000),
                )
                .addChannelOption((option) =>
                    option
                        .setName('channel')
                        .setDescription('Channel to send in (defaults to the current channel)')
                        .addChannelTypes(...TEXT_CHANNEL_TYPES)
                        .setRequired(false),
                )
                .addBooleanOption((option) =>
                    option
                        .setName('sticky')
                        .setDescription('Keep this message stuck to the bottom of the channel?')
                        .setRequired(false),
                ),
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
            logger.warn('Send interaction defer failed', {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'send',
            });
            return;
        }

        const rawMessage = interaction.options.getString('message');
        const message = cleanMultilineText(rawMessage, 2000, { typedNewlines: true });
        const sticky = interaction.options.getBoolean('sticky') ?? false;

        if (!message) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Message cannot be empty.',
            });
        }

        const channel = resolveTargetChannel(interaction);
        if (!channel) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Choose a text channel or run this command in one.',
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

        if (!botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I do not have permission to send messages in ${channel}.`,
            });
        }

        if (sticky && !botPermissions.has(PermissionFlagsBits.EmbedLinks)) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I need **Embed Links** in ${channel} to post a sticky message there.`,
            });
        }

        let sentMessage;
        let viaWebhook = true;
        if (sticky) {
            const result = await setSticky(client, {
                channel,
                type: 'text',
                content: message,
                createdBy: interaction.user.id,
            });
            sentMessage = result.message;
            viaWebhook = result.viaWebhook;
        } else {
            const allowEveryone = memberPermissions.has(PermissionFlagsBits.MentionEveryone);
            sentMessage = await channel.send({
                content: message,
                allowedMentions: { parse: allowEveryone ? ['users', 'roles', 'everyone'] : ['users', 'roles'] },
            });
        }

        await logEvent({
            client,
            guild: interaction.guild,
            event: {
                action: sticky ? 'Sticky Message Set' : 'Bot Message Sent',
                target: `${channel} (${channel.id})`,
                executor: `${interaction.user.tag} (${interaction.user.id})`,
                reason: message.length > 200
                    ? `${message.slice(0, 197)}...`
                    : message,
                metadata: {
                    channelId: channel.id,
                    messageId: sentMessage.id,
                    moderatorId: interaction.user.id,
                    messageLength: message.length,
                    sticky,
                },
            },
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [
                successEmbed(
                    sticky ? 'Message Sent & Stuck' : 'Message Sent',
                    sticky
                        ? `Posted in ${channel} and stuck to the bottom. [Jump to message](${sentMessage.url})\nUse \`/sticky remove\` to unstick it.${viaWebhook ? '' : '\n💡 Give me **Manage Webhooks** in that channel and the sticky will show as its own sender, separate from my other messages.'}`
                        : `Posted in ${channel}. [Jump to message](${sentMessage.url})`,
                ),
            ],
            flags: MessageFlags.Ephemeral,
        });
    },
};
