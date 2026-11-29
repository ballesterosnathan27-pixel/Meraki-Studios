import { MessageFlags } from 'discord.js';
import { castVote, buildSuggestionContainer, SUGGEST_UP_ID } from '../services/suggestionService.js';
import { logger } from '../utils/logger.js';

export default async function suggestionButtonHandler(interaction, client, args = []) {
    const [suggestionId] = args;
    if (!suggestionId || !interaction.guildId) {
        return;
    }

    const direction = interaction.customId.startsWith(SUGGEST_UP_ID) ? 'up' : 'down';
    const updated = await castVote(interaction.guildId, suggestionId, interaction.user.id, direction);

    if (!updated) {
        await interaction.reply({
            content: '❌ This suggestion could not be found anymore, so votes can\'t be counted.',
            flags: MessageFlags.Ephemeral,
        });
        return;
    }

    await interaction.update({
        components: [buildSuggestionContainer(updated)],
        flags: MessageFlags.IsComponentsV2,
    });

    logger.debug('Suggestion vote recorded', {
        guildId: interaction.guildId,
        suggestionId,
        userId: interaction.user.id,
        direction,
    });
}
