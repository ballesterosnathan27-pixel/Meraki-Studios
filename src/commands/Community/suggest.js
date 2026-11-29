import { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { getGuildConfig } from '../../services/config/guildConfig.js';
import { resolveLogChannel } from '../../services/loggingService.js';
import {
    SUGGESTION_MAX_LENGTH,
    buildSuggestionContainer,
    createSuggestionId,
    deleteSuggestion,
    saveSuggestion,
} from '../../services/suggestionService.js';
import { logger } from '../../utils/logger.js';

export default {
    data: new SlashCommandBuilder()
        .setName('suggest')
        .setDescription('Submit a suggestion for the server.')
        .setDMPermission(false)
        .addStringOption(option =>
            option
                .setName('suggestion')
                .setDescription('What would you like to suggest?')
                .setRequired(true)
                .setMinLength(5)
                .setMaxLength(SUGGESTION_MAX_LENGTH),
        ),
    category: 'Community',

    async execute(interaction, config, client) {
        const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!deferred) {
            return;
        }

        const content = interaction.options.getString('suggestion', true).trim();
        if (content.length < 5) {
            return await replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Your suggestion is too short. Please add a little more detail.',
            });
        }

        const guildConfig = await getGuildConfig(client, interaction.guildId);
        const channelId = resolveLogChannel(guildConfig, 'suggestions');

        if (!channelId) {
            return await replyUserError(interaction, {
                type: ErrorTypes.CONFIGURATION,
                message: 'The suggestions channel has not been set up yet. Ask an admin to use `/logging channel` and pick **Suggestions**.',
            });
        }

        const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
        if (!channel || !channel.isTextBased()) {
            return await replyUserError(interaction, {
                type: ErrorTypes.CONFIGURATION,
                message: 'The suggestions channel no longer exists. Ask an admin to set it again with `/logging channel`.',
            });
        }

        const botPerms = channel.permissionsFor(interaction.guild.members.me);
        if (!botPerms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
            return await replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I don't have permission to send messages in ${channel}. Please let an admin know.`,
            });
        }

        const record = {
            id: createSuggestionId(),
            guildId: interaction.guildId,
            authorId: interaction.user.id,
            channelId: channel.id,
            messageId: null,
            content,
            createdAt: Date.now(),
            upvotes: [],
            downvotes: [],
        };

        await saveSuggestion(record);

        let message;
        try {
            message = await channel.send({
                components: [buildSuggestionContainer(record)],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            await deleteSuggestion(record.guildId, record.id).catch(() => {});
            throw error;
        }

        await saveSuggestion({ ...record, messageId: message.id });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [successEmbed(
                'Suggestion Submitted',
                `Your suggestion has been posted in ${channel}. Thank you for helping improve the server!`,
            )],
        });

        logger.info('Suggestion submitted', {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            suggestionId: record.id,
            length: content.length,
        });
    },
};
