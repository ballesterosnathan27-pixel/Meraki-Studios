import { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getGuildConfig, setGuildConfig } from '../../services/config/guildConfig.js';
import { buildPanelPayload } from '../../services/ticketPanel.js';
import { logger } from '../../utils/logger.js';

export default {
    data: new SlashCommandBuilder()
        .setName('ticketpanel')
        .setDescription('Posts the Order Here ticket panel.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .setDMPermission(false)
        .addChannelOption((option) =>
            option
                .setName('channel')
                .setDescription('Where to post the panel.')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true),
        ),
    category: 'ticket',

    async execute(interaction, config, client) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const channel = interaction.options.getChannel('channel');
            const payload = buildPanelPayload();
            const guildConfig = await getGuildConfig(client, interaction.guildId);

            // Re-running the command updates the existing panel instead of posting a second one.
            let message = null;
            if (guildConfig.ticketPanelChannelId === channel.id && guildConfig.ticketPanelMessageId) {
                const old = await channel.messages.fetch(guildConfig.ticketPanelMessageId).catch(() => null);
                if (old?.flags?.has(MessageFlags.IsComponentsV2)) {
                    message = await old.edit({ ...payload, attachments: [] });
                }
            }
            if (!message) message = await channel.send(payload);

            guildConfig.ticketPanelChannelId = channel.id;
            guildConfig.ticketPanelMessageId = message.id;
            await setGuildConfig(client, interaction.guildId, guildConfig);

            await interaction.editReply({ content: `Panel posted: ${message.url}` });
        } catch (error) {
            logger.error('ticketpanel failed', { error: error.message, stack: error.stack });
            await interaction.editReply({ content: `Could not post the panel: ${error.message}` });
        }
    },
};
