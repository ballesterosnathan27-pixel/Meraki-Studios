import { EmbedBuilder, MessageFlags } from 'discord.js';
import { getTicketData, saveTicketData } from '../../../utils/database.js';
import { logger } from '../../../utils/logger.js';
import { getColor } from '../../../config/bot.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { buildSurveyPayload, surveyBaseDescription } from '../../../utils/ticket/ticketSurvey.js';

function buildEmbed(title, description, colorName) {
    return new EmbedBuilder().setTitle(title).setDescription(description).setColor(getColor(colorName));
}

// The comment is only saved here. It is sent together with the stars when "Submit Review" is pressed.
export default {
    name: 'ticket_feedback_comment_modal',

    async execute(interaction, client, args) {
        const [guildId, channelId] = args;

        if (!guildId || !channelId) {
            await InteractionHelper.safeReply(interaction, {
                embeds: [buildEmbed('⚠️ Invalid Feedback Submission', 'This feedback form appears to be malformed.', 'error')],
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        const comment = interaction.fields.getTextInputValue('feedback_comment')?.trim();
        if (!comment) {
            await InteractionHelper.safeReply(interaction, {
                embeds: [buildEmbed('⚠️ Empty Feedback', 'Please enter a comment before saving.', 'warning')],
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        // Update the survey message in place when the form was opened from it.
        const fromMessage = interaction.isFromMessage?.() ?? false;
        const acknowledged = fromMessage
            ? await interaction.deferUpdate().then(() => true).catch(() => false)
            : await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!acknowledged) return;

        const reply = (options) => InteractionHelper.safeEditReply(interaction, options);

        let ticketData;
        try {
            ticketData = await getTicketData(guildId, channelId);
        } catch (err) {
            logger.warn('ticketFeedbackComment: failed to load ticket data', { guildId, channelId, error: err.message });
        }

        if (!ticketData) {
            await reply({ embeds: [buildEmbed('⚠️ Ticket Not Found', 'Could not find the ticket associated with this feedback.', 'error')], components: [] });
            return;
        }
        if (interaction.user.id !== ticketData.userId) {
            await reply({ embeds: [buildEmbed('❌ Not Allowed', 'Only the ticket creator can submit feedback for this ticket.', 'error')], components: [] });
            return;
        }
        if (ticketData.feedback?.rating) {
            await reply({ embeds: [buildEmbed('✅ Already Submitted', 'Your review for this ticket was already submitted. Thank you!', 'success')], components: [] });
            return;
        }

        ticketData.feedback = { ...ticketData.feedback, comment, commentSavedAt: new Date().toISOString() };
        try {
            await saveTicketData(guildId, channelId, ticketData);
        } catch (err) {
            logger.error('ticketFeedbackComment: failed to save comment', { guildId, channelId, error: err.message });
        }

        if (fromMessage) {
            await reply(
                buildSurveyPayload({
                    guildId,
                    channelId,
                    description: surveyBaseDescription(interaction.message.embeds[0]?.description),
                    pendingRating: ticketData.feedback.pendingRating ?? null,
                    comment,
                }),
            );
        } else {
            await reply({
                embeds: [buildEmbed('✅ Comment Saved', 'Your comment was saved. Press **Submit Review** on the survey to send it.', 'success')],
            });
        }
    },
};
