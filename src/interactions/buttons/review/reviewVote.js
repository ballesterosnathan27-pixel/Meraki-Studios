import { MessageFlags } from 'discord.js';
import {
    REVIEW_VOTE_ID,
    buildReviewMessage,
    castVote,
    ensureReviewTables,
    fetchReviewer,
    getReview,
    getVoteCounts,
    resolveDesignerInfo,
} from '../../../services/reviewService.js';

// Handles the up / down buttons under a customer review (customId: review_vote:<up|down>:<reviewId>).
export default {
    name: REVIEW_VOTE_ID,

    async execute(interaction, client, args = []) {
        const [direction, reviewId] = args;

        if (!['up', 'down'].includes(direction) || !/^\d+$/.test(reviewId ?? '')) {
            return await interaction.reply({
                content: 'This button is no longer valid.',
                flags: MessageFlags.Ephemeral,
            });
        }

        const pool = client.db?.db?.pool;
        if (!pool) {
            return await interaction.reply({
                content: 'The database is currently unavailable. Please try again later.',
                flags: MessageFlags.Ephemeral,
            });
        }

        // Acknowledge right away so the button never shows "interaction failed".
        await interaction.deferUpdate();

        await ensureReviewTables(pool);

        const review = await getReview(pool, reviewId);
        if (!review) {
            return await interaction.followUp({
                content: 'That review could not be found.',
                flags: MessageFlags.Ephemeral,
            });
        }

        await castVote(pool, reviewId, interaction.user.id, direction);

        const votes = await getVoteCounts(pool, reviewId);
        const user = await fetchReviewer(client, review.user_id);

        // The images stay attached to the message, so only the components are rebuilt.
        const guild = interaction.guild ?? client.guilds.cache.get(review.guild_id);
        const designers = await resolveDesignerInfo(guild, review.designer);
        const { files, ...message } = buildReviewMessage({ review, user, votes, designers });

        await interaction.editReply({
            ...message,
            attachments: [...interaction.message.attachments.values()],
        });
    },
};
