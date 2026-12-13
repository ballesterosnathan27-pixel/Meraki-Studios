import { EmbedBuilder, ModalBuilder, ActionRowBuilder, TextInputBuilder, TextInputStyle, MessageFlags } from 'discord.js';
import { getTicketData, saveTicketData } from '../../../utils/database.js';
import { logger } from '../../../utils/logger.js';
import { getColor } from '../../../config/bot.js';
import { logTicketFeedback } from '../../../utils/ticket/ticketLogging.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { publishTicketReview } from '../../../services/reviewService.js';
import { STAR_LABELS, buildSurveyPayload, surveyBaseDescription } from '../../../utils/ticket/ticketSurvey.js';

function notice(title, description, colorName) {
    return {
        embeds: [new EmbedBuilder().setTitle(title).setDescription(description).setColor(getColor(colorName))],
        components: [],
    };
}

/** Loads the ticket and checks that the person clicking is its owner and has not submitted yet. */
async function loadSurveyTicket(interaction, guildId, channelId) {
    let ticketData;
    try {
        ticketData = await getTicketData(guildId, channelId);
    } catch (err) {
        logger.warn('ticketFeedback: failed to load ticket data', { guildId, channelId, error: err.message });
    }

    if (!ticketData) {
        await InteractionHelper.safeEditReply(interaction, notice('⚠️ Ticket Not Found', 'Could not find the ticket associated with this survey.', 'error'));
        return null;
    }
    if (interaction.user.id !== ticketData.userId) {
        await InteractionHelper.safeEditReply(interaction, notice('❌ Not Allowed', 'Only the ticket creator can submit feedback for this ticket.', 'error'));
        return null;
    }
    if (ticketData.feedback?.rating) {
        await InteractionHelper.safeEditReply(
            interaction,
            notice('✅ Already Submitted', `You already rated this ticket **${STAR_LABELS[ticketData.feedback.rating]}**.\nThank you for your feedback!`, 'success'),
        );
        return null;
    }
    return ticketData;
}

// Clicking a star only selects it. Nothing is sent until "Submit Review" is pressed.
const feedbackHandler = {
    name: 'ticket_feedback',

    async execute(interaction, client, args) {
        const [guildId, channelId, ratingStr] = args;
        const rating = parseInt(ratingStr, 10);

        if (!guildId || !channelId || !(rating >= 1 && rating <= 5)) {
            await InteractionHelper.safeReply(interaction, {
                ...notice('⚠️ Invalid Feedback Link', 'This feedback link appears to be malformed.', 'error'),
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        try {
            await interaction.deferUpdate();
        } catch (err) {
            logger.warn('ticketFeedback: interaction expired before deferUpdate', { guildId, channelId, error: err.message });
            return;
        }

        const ticketData = await loadSurveyTicket(interaction, guildId, channelId);
        if (!ticketData) return;

        ticketData.feedback = { ...ticketData.feedback, pendingRating: rating };
        try {
            await saveTicketData(guildId, channelId, ticketData);
        } catch (err) {
            logger.error('ticketFeedback: failed to save selected rating', { guildId, channelId, error: err.message });
        }

        await InteractionHelper.safeEditReply(
            interaction,
            buildSurveyPayload({
                guildId,
                channelId,
                description: surveyBaseDescription(interaction.message.embeds[0]?.description),
                pendingRating: rating,
                comment: ticketData.feedback?.comment,
            }),
        );
    },
};

const commentHandler = {
    name: 'ticket_feedback_comment',

    async execute(interaction, client, args) {
        const [guildId, channelId] = args;

        if (!guildId || !channelId) {
            await interaction.update(notice('⚠️ Invalid Feedback Link', 'This feedback action appears to be malformed.', 'error'));
            return;
        }

        let existingComment = '';
        try {
            existingComment = (await getTicketData(guildId, channelId))?.feedback?.comment ?? '';
        } catch {
            // no saved comment yet
        }

        const commentInput = new TextInputBuilder()
            .setCustomId('feedback_comment')
            .setLabel('Your feedback')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('Share what went well or how we can improve...')
            .setRequired(true)
            .setMaxLength(1000);
        if (existingComment) commentInput.setValue(existingComment);

        const modal = new ModalBuilder()
            .setCustomId(`ticket_feedback_comment_modal:${guildId}:${channelId}`)
            .setTitle('Add Your Comment')
            .addComponents(new ActionRowBuilder().addComponents(commentInput));

        await interaction.showModal(modal);
    },
};

// "Submit Review" sends everything: the rating, the comment, and the review card.
const submitHandler = {
    name: 'ticket_feedback_submit',

    async execute(interaction, client, args) {
        const [guildId, channelId] = args;

        if (!guildId || !channelId) {
            await InteractionHelper.safeReply(interaction, {
                ...notice('⚠️ Invalid Feedback Link', 'This feedback action appears to be malformed.', 'error'),
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        try {
            await interaction.deferUpdate();
        } catch (err) {
            logger.warn('ticketFeedbackSubmit: interaction expired before deferUpdate', { guildId, channelId, error: err.message });
            return;
        }

        const ticketData = await loadSurveyTicket(interaction, guildId, channelId);
        if (!ticketData) return;

        const rating = ticketData.feedback?.pendingRating;
        if (!rating) {
            await interaction.followUp({ content: 'Please select a star rating first.', flags: MessageFlags.Ephemeral });
            return;
        }
        const comment = ticketData.feedback?.comment;

        const { pendingRating, ...saved } = ticketData.feedback;
        ticketData.feedback = { ...saved, rating, submittedAt: new Date().toISOString() };
        try {
            await saveTicketData(guildId, channelId, ticketData);
        } catch (err) {
            logger.error('ticketFeedbackSubmit: failed to save feedback', { guildId, channelId, rating, error: err.message });
        }

        // Post the review card (same look as /review) in the review channel.
        try {
            const review = await publishTicketReview({
                client: interaction.client,
                guildId,
                userId: interaction.user.id,
                ticketData,
                rating,
                comment,
            });
            if (review) {
                ticketData.feedback = { ...ticketData.feedback, reviewId: review.reviewId, reviewMessageId: review.messageId };
                await saveTicketData(guildId, channelId, ticketData);
            }
        } catch (err) {
            logger.warn('ticketFeedbackSubmit: failed to post the review', { guildId, channelId, error: err.message });
        }

        try {
            await logTicketFeedback({
                client: interaction.client,
                guildId,
                ticketNumber: ticketData.id,
                ticketChannelId: channelId,
                userId: interaction.user.id,
                rating,
                comment,
            });
        } catch (err) {
            logger.warn('ticketFeedbackSubmit: failed to send log', { guildId, channelId, error: err.message });
        }

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [
                new EmbedBuilder()
                    .setTitle('✅ Thanks for your review!')
                    .setDescription(
                        `You rated your experience **${STAR_LABELS[rating]}**.` +
                            `${comment ? `\n\n**Your comment:** ${comment}` : ''}\n\nYour review has been submitted. Thank you for choosing Meraki Studios!`,
                    )
                    .setColor(getColor('success'))
                    .setTimestamp(),
            ],
            components: [],
        });

        logger.info('Ticket feedback submitted', { guildId, channelId, userId: interaction.user.id, rating });
    },
};

// Kept so older surveys (which still have a "No thanks" button) keep working.
const declineHandler = {
    name: 'ticket_feedback_decline',

    async execute(interaction) {
        await interaction.update({
            embeds: [
                new EmbedBuilder()
                    .setTitle('👋 No problem!')
                    .setDescription('You can always reach out again if you need further support.')
                    .setColor(getColor('default')),
            ],
            components: [],
        });
    },
};

export default [feedbackHandler, commentHandler, submitHandler, declineHandler];
