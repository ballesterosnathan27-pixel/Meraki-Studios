import { TOS_BUTTON_ID, buildTosPayload } from '../../../services/ticketPanel.js';

export default {
    name: TOS_BUTTON_ID,
    async execute(interaction) {
        await interaction.reply(buildTosPayload());
    },
};
