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

        let stage = 'start';
        try {
            stage = 'ensure tables';
            await ensureReviewTables(pool);

            stage = 'load review';
            const review = await getReview(pool, reviewId);
            if (!review) {
                return await interaction.followUp({
                    content: 'That review could not be found.',
                    flags: MessageFlags.Ephemeral,
                });
            }

            stage = 'save vote';
            await castVote(pool, reviewId, interaction.user.id, direction);

            stage = 'count votes';
            const votes = await getVoteCounts(pool, reviewId);

            stage = 'fetch reviewer';
            const user = await fetchReviewer(client, review.user_id);

            // Discord does not list the card's banner/footer images on the message, so they
            // are re-uploaded on every edit (files) and the old attachment list is cleared.
            stage = 'edit message';
            await interaction.message.edit({
                ...buildReviewMessage({ review, user, votes }),
                attachments: [],
            });
        } catch (error) {
            logger.error(`review_vote failed at "${stage}": ${error?.message}`, error);
            await interaction.followUp({
                content: 'Your vote could not be saved. Please try again.',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }
    },
};
