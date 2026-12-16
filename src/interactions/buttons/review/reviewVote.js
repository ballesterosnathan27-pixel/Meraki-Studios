import { MessageFlags } from 'discord.js';
import { logger } from '../../../utils/logger.js';
import {
    REVIEW_VOTE_ID,
    buildReviewMessage,
    castVote,
    ensureReviewTables,
    fetchReviewer,
    getReview,
    getVoteCounts,
} from '../../../services/reviewService.js';

// Handles the up / down buttons under a customer review (customId: review_vote:<up|down>:<reviewId>).
export default {
    name: REVIEW_VOTE_ID,

    async execute(interaction, client, args = []) {
        const [direction, reviewId] = args;
        logger.info(`review_vote clicked: ${interaction.customId} by ${interaction.user.id}`);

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

        await interaction.deferUpdate();

        try {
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

            const { files, ...message } = buildReviewMessage({ review, user, votes });

            await interaction.message.edit({
                ...message,
                attachments: [...interaction.message.attachments.values()].map(a => ({ id: a.id })),
            });
        } catch (error) {
            // Without this, a failure here is silent and the button just looks dead.
            logger.error('review_vote failed:', error);
            await interaction.followUp({
                content: 'Your vote could not be saved. Please try again.',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }
    },
};
