// ticketSurvey.js — the rating survey sent to the customer when their ticket closes.
// Pick a star (highlighted, not sent yet) -> optionally write a comment -> press Submit Review.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';

export const STAR_LABELS = {
    1: '⭐ 1 — Poor',
    2: '⭐ 2 — Below Average',
    3: '⭐ 3 — Average',
    4: '⭐ 4 — Good',
    5: '⭐ 5 — Excellent',
};

const EXTRAS_MARKER = '\n\n**Your ';

/** The text above the rating / comment lines, so it can be reused when the survey is redrawn. */
export function surveyBaseDescription(description = '') {
    return description.split(EXTRAS_MARKER)[0];
}

export function buildSurveyPayload({ guildId, channelId, description, pendingRating = null, comment = null }) {
    const extras = [];
    if (pendingRating) extras.push(`**Your rating:** ${'⭐'.repeat(pendingRating)} (${pendingRating}/5)`);
    if (comment) extras.push(`**Your comment:** ${comment.length > 300 ? `${comment.slice(0, 300)}…` : comment}`);

    const embed = new EmbedBuilder()
        .setTitle('⭐ How was your support experience?')
        .setDescription(extras.length ? `${description}\n\n${extras.join('\n')}` : description)
        .setColor(0xF1C40F)
        .setFooter({ text: 'Your feedback helps us improve.' });

    const base = `ticket_feedback:${guildId}:${channelId}`;
    const stars = new ActionRowBuilder().addComponents(
        [1, 2, 3, 4, 5].map((n) =>
            new ButtonBuilder()
                .setCustomId(`${base}:${n}`)
                .setLabel(`⭐ ${n}`)
                .setStyle(n === pendingRating ? ButtonStyle.Primary : ButtonStyle.Secondary),
        ),
    );

    const actions = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`ticket_feedback_comment:${guildId}:${channelId}`)
            .setLabel(comment ? '✍️ Edit Comment' : '✍️ Add Comment')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`ticket_feedback_submit:${guildId}:${channelId}`)
            .setLabel('✅ Submit Review')
            .setStyle(ButtonStyle.Success)
            .setDisabled(!pendingRating),
    );

    return { embeds: [embed], components: [stars, actions] };
}
