
import {
    SlashCommandBuilder,
    MessageFlags,
} from 'discord.js';
import { buildReviewMessage, ensureReviewTables } from '../../../services/reviewService.js';

export default {
    data: new SlashCommandBuilder()
        .setName('review')
        .setDescription('Submit a customer review for Meraki Studios')

        .addIntegerOption(option =>
            option
                .setName('rating')
                .setDescription('Rate your experience from 1 to 5 stars')
                .setRequired(true)
                .setMinValue(1)
                .setMaxValue(5)
        )

        .addStringOption(option =>
            option
                .setName('designer')
                .setDescription('Name of the designer who handled your order')
                .setRequired(true)
                .setMaxLength(100)
        )

        .addStringOption(option =>
            option
                .setName('review')
                .setDescription('Write about your experience')
                .setRequired(true)
                .setMaxLength(1000)
        ),

    async execute(interaction) {
        await interaction.deferReply({
            flags: MessageFlags.Ephemeral,
        });

        try {
            if (
                !interaction.guild ||
                !interaction.channel ||
                typeof interaction.channel.send !== 'function'
            ) {
                return interaction.editReply({
                    content: 'This command can only be used in a server text channel.',
                });
            }

            const pool = interaction.client.db?.db?.pool;

            if (!pool) {
                return interaction.editReply({
                    content: 'The database is currently unavailable.',
                });
            }

            await ensureReviewTables(pool);

            const rating = interaction.options.getInteger('rating');
            const designer = interaction.options.getString('designer');
            const review = interaction.options.getString('review');

            const result = await pool.query(
                `INSERT INTO meraki_reviews
                    (guild_id, user_id, rating, review, designer, channel_id)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id, created_at`,
                [
                    interaction.guildId,
                    interaction.user.id,
                    rating,
                    review,
                    designer,
                    interaction.channelId,
                ]
            );

            const { id: reviewId, created_at: createdAt } = result.rows[0];

            // One message: banner, line, review, who/when, vote buttons, footer.
            const message = await interaction.channel.send(
                buildReviewMessage({
                    review: {
                        id: reviewId,
                        user_id: interaction.user.id,
                        rating,
                        review,
                        designer,
                        created_at: createdAt,
                    },
                    user: interaction.user,
                    votes: { up: 0, down: 0 },
                })
            );

            await pool.query(
                `UPDATE meraki_reviews
                 SET message_id = $1
                 WHERE id = $2`,
                [message.id, reviewId]
            );

            return interaction.editReply({
                content: 'Your review has been submitted. Thank you for choosing Meraki Studios!',
            });

        } catch (error) {
            console.error('Review command error:', error);

            return interaction.editReply({
                content: 'Something went wrong while submitting your review. Please try again.',
            });
        }
    },
};
