import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
} from 'discord.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { botConfig } from '../../config/bot.js';

import giveawayCreate from './modules/giveaway_create.js';
import giveawayEnd from './modules/giveaway_end.js';
import giveawayReroll from './modules/giveaway_reroll.js';
import giveawayDelete from './modules/giveaway_delete.js';

const GIVEAWAY_MIN_WINNERS = botConfig.giveaways?.minimumWinners ?? 1;
const GIVEAWAY_MAX_WINNERS = botConfig.giveaways?.maximumWinners ?? 10;

export default {
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('Create and manage giveaways.')
        .setDMPermission(false)
        .addSubcommand((subcommand) =>
            subcommand
                .setName('create')
                .setDescription('Starts a new giveaway in a specified channel.')
                .addStringOption((option) =>
                    option
                        .setName('duration')
                        .setDescription('How long the giveaway should last (e.g., 1h, 30m, 5d).')
                        .setRequired(true),
                )
                .addIntegerOption((option) =>
                    option
                        .setName('winners')
                        .setDescription('The number of winners to pick.')
                        .setMinValue(GIVEAWAY_MIN_WINNERS)
                        .setMaxValue(GIVEAWAY_MAX_WINNERS)
                        .setRequired(true),
                )
                .addStringOption((option) =>
                    option
                        .setName('prize')
                        .setDescription('The prize being given away.')
                        .setRequired(true),
                )
                .addChannelOption((option) =>
                    option
                        .setName('channel')
                        .setDescription('The channel to send the giveaway to (defaults to current channel).')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(false),
                )
                .addAttachmentOption((option) =>
                    option
                        .setName('banner')
                        .setDescription('Custom banner image for this giveaway (optional).')
                        .setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('end')
                .setDescription('Ends an active giveaway immediately and picks the winner(s).')
                .addStringOption((option) =>
                    option
                        .setName('messageid')
                        .setDescription('The message ID of the giveaway to end.')
                        .setRequired(true),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('reroll')
                .setDescription('Rerolls the winner(s) for an ended giveaway.')
                .addStringOption((option) =>
                    option
                        .setName('messageid')
                        .setDescription('The message ID of the ended giveaway.')
                        .setRequired(true),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('delete')
                .setDescription('Deletes a giveaway message and removes it from the database.')
                .addStringOption((option) =>
                    option
                        .setName('messageid')
                        .setDescription('The message ID of the giveaway to delete.')
                        .setRequired(true),
                ),
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    category: 'Giveaway',

    async execute(interaction, config, client) {
        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'create') return await giveawayCreate.execute(interaction, config, client);
        if (subcommand === 'end') return await giveawayEnd.execute(interaction, config, client);
        if (subcommand === 'reroll') return await giveawayReroll.execute(interaction, config, client);
        if (subcommand === 'delete') return await giveawayDelete.execute(interaction, config, client);

        return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'Unknown subcommand.' });
    },
};
