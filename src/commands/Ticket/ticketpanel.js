import { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getGuildConfig, setGuildConfig } from '../../services/config/guildConfig.js';
import { buildPanelPayload } from '../../services/ticketPanel.js';
import { logger } from '../../utils/logger.js';

// What the bot needs in the panel channel.
const NEEDED = [
    ['ViewChannel', PermissionFlagsBits.ViewChannel],
    ['SendMessages', PermissionFlagsBits.SendMessages],
    ['EmbedLinks', PermissionFlagsBits.EmbedLinks],
    ['AttachFiles', PermissionFlagsBits.AttachFiles],
    ['ReadMessageHistory', PermissionFlagsBits.ReadMessageHistory],
];

export default {
    data: new SlashCommandBuilder()
        .setName('ticketpanel')
        .setDescription('Posts the Order Here ticket panel and sets the ticket system options.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .setDMPermission(false)
        .addChannelOption((o) =>
            o.setName('channel').setDescription('Where to post the panel.').addChannelTypes(ChannelType.GuildText).setRequired(true),
        )
        .addChannelOption((o) =>
            o.setName('category').setDescription('Category where new tickets are created.').addChannelTypes(ChannelType.GuildCategory),
        )
        .addChannelOption((o) =>
            o.setName('closed_category').setDescription('Category where closed tickets are moved.').addChannelTypes(ChannelType.GuildCategory),
        )
        .addRoleOption((o) => o.setName('staff_role').setDescription('Role that can see and manage tickets.'))
        .addIntegerOption((o) =>
            o.setName('max_tickets_per_user').setDescription('Open tickets allowed per member (default 3).').setMinValue(1).setMaxValue(10),
        )
        .addBooleanOption((o) => o.setName('dm_on_close').setDescription('DM the member when their ticket closes.')),
    category: 'ticket',

    async execute(interaction, config, client) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const picked = interaction.options.getChannel('channel');
            const channel = await interaction.guild.channels.fetch(picked.id).catch(() => null);

            // Check the bot's permissions first so a failure says exactly what is missing.
            const perms = channel?.permissionsFor(interaction.guild.members.me);
            const missing = NEEDED.filter(([, flag]) => !perms?.has(flag)).map(([name]) => name);
            if (!channel || missing.length) {
                return interaction.editReply({
                    content:
                        `I can't post in ${picked}. I'm missing: **${missing.join(', ') || 'access to the channel'}**.\n` +
                        `Open the channel settings > Permissions, add the bot's role (Meraki Studios) and allow those permissions, then run the command again.`,
                });
            }

            const guildConfig = await getGuildConfig(client, interaction.guildId);

            // Only overwrite the options you actually fill in, so re-running is safe.
            const category = interaction.options.getChannel('category');
            const closedCategory = interaction.options.getChannel('closed_category');
            const staffRole = interaction.options.getRole('staff_role');
            const maxTickets = interaction.options.getInteger('max_tickets_per_user');
            const dmOnClose = interaction.options.getBoolean('dm_on_close');
            if (category) guildConfig.ticketCategoryId = category.id;
            if (closedCategory) guildConfig.ticketClosedCategoryId = closedCategory.id;
            if (staffRole) guildConfig.ticketStaffRoleId = staffRole.id;
            if (maxTickets) guildConfig.maxTicketsPerUser = maxTickets;
            if (dmOnClose !== null) guildConfig.dmOnClose = dmOnClose;

            const payload = buildPanelPayload();

            // Re-running the command updates the existing panel instead of posting a second one.
            // If the old panel can't be edited (deleted, or not the same kind of message), post a fresh one.
            let message = null;
            let old = null;
            if (guildConfig.ticketPanelChannelId === channel.id && guildConfig.ticketPanelMessageId) {
                old = await channel.messages.fetch(guildConfig.ticketPanelMessageId).catch(() => null);
                if (old?.flags?.has(MessageFlags.IsComponentsV2)) {
                    try {
                        message = await old.edit({ ...payload, attachments: [] });
                    } catch (error) {
                        logger.warn('Could not edit the old ticket panel, posting a new one', { error: error.message });
                    }
                }
            }
            if (!message) {
                message = await channel.send(payload);
                if (old) await old.delete().catch(() => {});
            }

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
