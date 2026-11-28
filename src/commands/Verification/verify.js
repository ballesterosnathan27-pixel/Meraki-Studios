import { SlashCommandBuilder } from 'discord.js';
import { startVerification } from '../../handlers/verificationButtons.js';

export default {
    data: new SlashCommandBuilder()
        .setName('verify')
        .setDescription('Verify yourself and gain access to the server'),

    async execute(interaction, config, client) {
        // Uses the same flow as the panel button, so the captcha can't be skipped.
        await startVerification(interaction, client, 'command_self');
    }
};
