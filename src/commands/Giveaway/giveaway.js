import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
} from 'discord.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { botConfig } from '../../config/bot.js';
import { GIVEAWAY_PRESETS } from '../../services/giveawayService.js';

import giveawayCreate from './modules/giveaway_create.js';
import giveawayEnd from './modules/giveaway_end.js';
import giveawayReroll from './modules/giveaway_reroll.js';
import giveawayDelete from './modules/giveaway_delete.js';

const GIVEAWAY_MIN_WINNERS = botConfig.giveaways?.minimumWinners ?? 1;
const GIVEAWAY_MAX_WINNERS = botConfig.giveaways?.maximumWinners ?? 10;

// The "winners" box: pick a number from 1 to 10.
const WINNER_CHOICES = Array.from(
    { length: Math.min(25, GIVEAWAY_MAX_WINNERS - GIVEAWAY_MIN_WINNERS + 1) },
    (_, index) => ({ name: String(GIVEAWAY_MIN_WINNERS + index), value: GIVEAWAY_MIN_WINNERS + index }),
);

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
                        .addChoices(...WINNER_CHOICES)
                        .setRequired(true),
                )
                .addStringOption((option) =>
                    option
                        .setName('prize')
                        .setDescription('The prize being given away. Pick one from the list or type your own.')
                        .setMaxLength(256)
                        .setAutocomplete(true)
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
                        .setDescription('Upload your own banner image for this giveaway (optional).')
                        .setRequired(false),
                )
                .addStringOption((option) =>
                    option
                        .setName('banner_url')
                        .setDescription('Or type a link to your own banner image (optional).')
                        .setRequired(false),
                )
                .addStringOption((option) =>
                    option
                        .setName('template')
                        .setDescription('Or pick a ready-made banner (optional).')
                        .addChoices(...GIVEAWAY_PRESETS.map(p => ({ name: p.label, value: p.key })))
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

    // Suggestions for the prize box (you can still type any prize you like).
    async autocomplete(interaction) {
        const focused = interaction.options.getFocused(true);
        if (focused.name !== 'prize') return interaction.respond([]);

        const typed = String(focused.value ?? '').toLowerCase().trim();
        const matches = GIVEAWAY_PRESETS.filter(p =>
            !typed || p.label.toLowerCase().includes(typed) || p.prize.toLowerCase().includes(typed));
        return interaction.respond(matches.map(p => ({ name: p.label, value: p.prize })));
    },

    async execute(interaction, config, client) {
        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'create') return await giveawayCreate.execute(interaction, config, client);
        if (subcommand === 'end') return await giveawayEnd.execute(interaction, config, client);
        if (subcommand === 'reroll') return await giveawayReroll.execute(interaction, config, client);
        if (subcommand === 'delete') return await giveawayDelete.execute(interaction, config, client);

        return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'Unknown subcommand.' });
    },
};
