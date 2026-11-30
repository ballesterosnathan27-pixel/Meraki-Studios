import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { buildCountdownEmbed, startCountdown } from '../../handlers/countdownButtons.js';

const activeCountdowns = new Map();

const MAX_COUNTDOWN_SECONDS = 30 * 86400; // 30 days

export { activeCountdowns };

export default {
    data: new SlashCommandBuilder()
        .setName("countdown")
        .setDescription("Start a countdown timer (days, hours, minutes and/or seconds)")
        .addIntegerOption((option) =>
            option
                .setName("days")
                .setDescription("Number of days to count down (0-30)")
                .setMinValue(0)
                .setMaxValue(30)
                .setRequired(false),
        )
        .addIntegerOption((option) =>
            option
                .setName("hours")
                .setDescription("Number of hours to count down (0-720)")
                .setMinValue(0)
                .setMaxValue(720)
                .setRequired(false),
        )
        .addIntegerOption((option) =>
            option
                .setName("minutes")
                .setDescription("Number of minutes to count down (0-1440)")
                .setMinValue(0)
                .setMaxValue(1440)
                .setRequired(false),
        )
        .addIntegerOption((option) =>
            option
                .setName("seconds")
                .setDescription("Number of seconds to count down (0-59)")
                .setMinValue(0)
                .setMaxValue(59)
                .setRequired(false),
        )
        .addStringOption((option) =>
            option
                .setName("title")
                .setDescription("Optional title for the countdown")
                .setRequired(false),
        ),

    async execute(interaction) {
        // Private "thinking" state: we delete it at the end so only the countdown card is visible.
        const deferSuccess = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!deferSuccess) {
            logger.warn(`Countdown interaction defer failed`, {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'countdown'
            });
            return;
        }

        const days = interaction.options.getInteger("days") || 0;
        const hours = interaction.options.getInteger("hours") || 0;
        const minutes = interaction.options.getInteger("minutes") || 0;
        const seconds = interaction.options.getInteger("seconds") || 0;
        const title = interaction.options.getString("title") || "Countdown Timer";

        const totalSeconds = days * 86400 + hours * 3600 + minutes * 60 + seconds;

        if (totalSeconds <= 0) {
            throw new Error("Please specify a duration of at least 1 second.");
        }

        if (totalSeconds > MAX_COUNTDOWN_SECONDS) {
            throw new Error("Countdown cannot be longer than 30 days.");
        }

        const totalMs = totalSeconds * 1000;
        const endTime = Date.now() + totalMs;
        const countdownId = `${interaction.channelId}-${Date.now()}`;

        const message = await interaction.channel.send({
            embeds: [
                buildCountdownEmbed({ title, remainingMs: totalMs, totalMs, endTime, frame: 0 }),
            ],
        });

        const countdownData = {
            message,
            endTime,
            remainingTime: totalMs,
            totalTime: totalMs,
            title,
            frame: 0,
            lastRenderedSecond: totalSeconds,
            editing: false,
            interval: null,
        };

        activeCountdowns.set(countdownId, countdownData);
        startCountdown(countdownId, countdownData, activeCountdowns);

        // Remove the private "Countdown started!" message: only the countdown card stays.
        await interaction.deleteReply().catch(() => {});
    },
};
